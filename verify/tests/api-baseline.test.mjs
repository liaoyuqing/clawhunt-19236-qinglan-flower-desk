import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { call, errCode, login, loginAll, startApp, targetDir } from '../lib/harness.mjs';

let app, users;
before(async () => { app = await startApp(targetDir()); users = await loginAll(app.base); });
after(async () => { if (app) await app.stop(); });

test('baseline: health is public and protected endpoints demand a session', async () => {
  const health = await call(app.base, 'GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  const noAuth = await call(app.base, 'GET', '/orders');
  assert.equal(noAuth.status, 401);
  const bad = await call(app.base, 'POST', '/auth/login', null, { username: 'owner', password: 'wrong' });
  assert.equal(bad.status, 401);
  assert.equal(errCode(bad), 'invalid_credentials');
});

test('baseline: login, me and logout keep the legacy session flow', async () => {
  const l = await login(app.base, 'owner');
  assert.equal(l.user.role, 'owner');
  assert.equal(l.user.display_name, '林栀');
  const me = await call(app.base, 'GET', '/auth/me', l.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, 'owner');
  const out = await call(app.base, 'POST', '/auth/logout', l.token);
  assert.equal(out.status, 200);
  const afterOut = await call(app.base, 'GET', '/auth/me', l.token);
  assert.equal(afterOut.status, 401);
});

test('baseline: plans and meta remain readable for every role', async () => {
  for (const token of [users.owner.token, users.sub1.token, users.driver1.token]) {
    const plans = await call(app.base, 'GET', '/plans', token);
    assert.equal(plans.status, 200);
    assert.equal(plans.body.length, 4);
    assert.equal(plans.body[0].name, '晨光小束');
    assert.equal(plans.body[0].price_cents, 6800);
    const meta = await call(app.base, 'GET', '/meta', token);
    assert.equal(meta.status, 200);
    assert.equal(meta.body.weeks.length, 9);
  }
});

test('baseline: weekly calendar lists 54 seeded orders and subscribers only see their own', async () => {
  const ownerOrders = await call(app.base, 'GET', '/orders', users.owner.token);
  assert.equal(ownerOrders.status, 200);
  assert.equal(ownerOrders.body.length, 54);
  const weekOne = await call(app.base, 'GET', '/orders?week=2027-W01', users.owner.token);
  assert.equal(weekOne.body.length, 6);
  const subOrders = await call(app.base, 'GET', '/orders', users.sub1.token);
  assert.equal(subOrders.body.length, 9);
  assert.ok(subOrders.body.every((o) => o.subscriber_id === 8 && o.subscriber_name === '沈星'));
  const filtered = await call(app.base, 'GET', '/orders?week=2027-W02&status=scheduled', users.sub1.token);
  assert.equal(filtered.body.length, 1);
  assert.equal(filtered.body[0].week, '2027-W02');
  assert.equal(filtered.body[0].status, 'scheduled');
});

test('baseline: order detail is readable by its owner and denied to another subscriber', async () => {
  const own = await call(app.base, 'GET', '/orders/1', users.sub1.token);
  assert.equal(own.status, 200);
  assert.equal(own.body.subscriber_name, '沈星');
  assert.equal(own.body.plan_name, '晨光小束');
  assert.equal(own.body.status, 'scheduled');
  assert.ok(own.body.route_id === null || own.body.route_id === undefined);
  const other = await call(app.base, 'GET', '/orders/10', users.sub1.token, undefined, 'read-other-order');
  assert.equal(other.status, 403);
  assert.equal(errCode(other), 'forbidden');
});

test('baseline: read-only inventory keeps batches and marks expired or blocked stock unusable', async () => {
  const inv = await call(app.base, 'GET', '/inventory', users.florist1.token);
  assert.equal(inv.status, 200);
  assert.equal(inv.body.batches.length, 13);
  const expired = inv.body.batches.find((b) => b.batch_no === 'W-2700');
  assert.equal(expired.usable, false);
  const blocked = inv.body.batches.find((b) => b.batch_no === 'R-2703');
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.usable, false);
  const rose = inv.body.flowers.find((f) => f.id === 1);
  assert.equal(rose.available, 320);
  const ownerInv = await call(app.base, 'GET', '/inventory', users.owner.token);
  assert.equal(ownerInv.status, 200);
  const dispatcherInv = await call(app.base, 'GET', '/inventory', users.dispatcher.token, undefined, 'deny-inv-read');
  assert.equal(dispatcherInv.status, 403);
});

test('baseline: audit query is owner-only and starts from the seed entry', async () => {
  const ownerAudit = await call(app.base, 'GET', '/audit?limit=500', users.owner.token);
  assert.equal(ownerAudit.status, 200);
  assert.ok(ownerAudit.body.some((a) => a.action === 'seed' && a.outcome === 'allowed'));
  const floristAudit = await call(app.base, 'GET', '/audit', users.florist1.token, undefined, 'deny-audit-read');
  assert.equal(floristAudit.status, 403);
});
