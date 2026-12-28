import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { call, errCode, loginAll, startApp, targetDir } from '../lib/harness.mjs';

let app, users;
before(async () => { app = await startApp(targetDir()); users = await loginAll(app.base); });
after(async () => { if (app) await app.stop(); });

async function orders(token, week) {
  const res = await call(app.base, 'GET', '/orders?week=' + week, token);
  assert.equal(res.status, 200);
  return res.body;
}

test('schedule: generated orders are unique and idempotent under repeated and concurrent generation', async () => {
  const w03 = await orders(users.owner.token, '2027-W03');
  assert.equal(w03.length, 6);
  const sub1Order = (await orders(users.sub1.token, '2027-W03'))[0];
  const hold = await call(app.base, 'POST', '/holds', users.sub1.token, { from_week: '2027-W03', to_week: '2027-W03', kind: 'skip' }, 'hold-gen-1');
  assert.equal(hold.status, 200);
  assert.deepEqual(hold.body.cancelled_order_ids, [sub1Order.id]);
  assert.equal((await orders(users.sub1.token, '2027-W03')).length, 0);
  const release = await call(app.base, 'DELETE', '/holds?from_week=2027-W03&to_week=2027-W03', users.sub1.token, undefined, 'release-gen-1');
  assert.equal(release.status, 200);
  const gen1 = await call(app.base, 'POST', '/schedules/generate', users.dispatcher.token, { week: '2027-W03' });
  assert.equal(gen1.status, 200);
  assert.equal(gen1.body.created_order_ids.length, 1);
  assert.equal(gen1.body.total_orders, 6);
  const gen2 = await call(app.base, 'POST', '/schedules/generate', users.dispatcher.token, { week: '2027-W03' });
  assert.equal(gen2.status, 200);
  assert.equal(gen2.body.created_order_ids.length, 0);
  assert.equal(gen2.body.total_orders, 6);
  const sub3Order = (await orders(users.sub3.token, '2027-W03'))[0];
  const hold3 = await call(app.base, 'POST', '/holds', users.sub3.token, { from_week: '2027-W03', to_week: '2027-W03', kind: 'pause' }, 'hold-gen-2');
  assert.equal(hold3.status, 200);
  assert.deepEqual(hold3.body.cancelled_order_ids, [sub3Order.id]);
  const release3 = await call(app.base, 'DELETE', '/holds?from_week=2027-W03&to_week=2027-W03', users.sub3.token);
  assert.equal(release3.status, 200);
  const responses = await Promise.all(Array.from({ length: 8 }, (_, i) => call(app.base, 'POST', '/schedules/generate', users.dispatcher.token, { week: '2027-W03' }, 'gen-race-' + i)));
  for (const res of responses) assert.equal(res.status, 200);
  const created = responses.flatMap((r) => r.body.created_order_ids);
  assert.equal(created.length, 1);
  assert.equal(responses.reduce((n, r) => n + r.body.total_orders, 0), 48);
  const after = await orders(users.owner.token, '2027-W03');
  assert.equal(after.length, 6);
  assert.equal(new Set(after.map((o) => o.subscriber_id)).size, 6);
  const sub3After = await orders(users.sub3.token, '2027-W03');
  assert.equal(sub3After.length, 1);
});

test('schedule: pause and skip block generation before cutoff, release restores only before cutoff', async () => {
  const sub2Order = (await orders(users.sub2.token, '2027-W02'))[0];
  const hold = await call(app.base, 'POST', '/holds', users.sub2.token, { from_week: '2027-W02', to_week: '2027-W02', kind: 'pause' }, 'hold-before');
  assert.equal(hold.status, 200);
  assert.deepEqual(hold.body.cancelled_order_ids, [sub2Order.id]);
  assert.equal((await orders(users.sub2.token, '2027-W02')).length, 0);
  const holds = await call(app.base, 'GET', '/holds', users.sub2.token);
  assert.equal(holds.status, 200);
  assert.equal(holds.body.length, 1);
  assert.equal(holds.body[0].kind, 'pause');
  const gen = await call(app.base, 'POST', '/schedules/generate', users.dispatcher.token, { week: '2027-W02' });
  assert.equal(gen.status, 200);
  assert.equal(gen.body.created_order_ids.length, 0);
  assert.equal(gen.body.total_orders, 5);
  assert.equal((await orders(users.sub2.token, '2027-W02')).length, 0);
  const release = await call(app.base, 'DELETE', '/holds?from_week=2027-W02&to_week=2027-W02', users.sub2.token);
  assert.equal(release.status, 200);
  const genBack = await call(app.base, 'POST', '/schedules/generate', users.dispatcher.token, { week: '2027-W02' });
  assert.equal(genBack.status, 200);
  assert.equal(genBack.body.created_order_ids.length, 1);
  assert.equal(genBack.body.total_orders, 6);
  const restored = await orders(users.sub2.token, '2027-W02');
  assert.equal(restored.length, 1);
  assert.equal(restored[0].status, 'scheduled');
});

test('schedule: passed cutoff rejects hold changes and never backfills missed weeks', async () => {
  const sub4Order = (await orders(users.sub4.token, '2027-W02'))[0];
  const hold = await call(app.base, 'POST', '/holds', users.sub4.token, { from_week: '2027-W02', to_week: '2027-W02', kind: 'skip' });
  assert.equal(hold.status, 200);
  assert.deepEqual(hold.body.cancelled_order_ids, [sub4Order.id]);
  const clock = await call(app.base, 'POST', '/admin/clock', users.owner.token, { now: '2027-01-11T09:00:00+00:00' }, 'clock-late-1');
  assert.equal(clock.status, 200);
  const lateHold = await call(app.base, 'POST', '/holds', users.sub4.token, { from_week: '2027-W02', to_week: '2027-W02', kind: 'pause' });
  assert.equal(lateHold.status, 409);
  assert.equal(errCode(lateHold), 'cutoff_passed');
  const lateRelease = await call(app.base, 'DELETE', '/holds?from_week=2027-W02&to_week=2027-W02', users.sub4.token);
  assert.equal(lateRelease.status, 409);
  assert.equal(errCode(lateRelease), 'cutoff_passed');
  const gen = await call(app.base, 'POST', '/schedules/generate', users.dispatcher.token, { week: '2027-W02' });
  assert.equal(gen.status, 200);
  assert.equal(gen.body.created_order_ids.length, 0);
  assert.equal(gen.body.total_orders, 5);
  assert.equal((await orders(users.sub4.token, '2027-W02')).length, 0);
  const holds = await call(app.base, 'GET', '/holds', users.sub4.token);
  assert.equal(holds.body.length, 1);
  const reset = await call(app.base, 'POST', '/admin/clock', users.owner.token, { now: '2026-12-28T09:00:00+00:00' }, 'clock-reset-1');
  assert.equal(reset.status, 200);
  const releaseAfterReset = await call(app.base, 'DELETE', '/holds?from_week=2027-W02&to_week=2027-W02', users.sub4.token);
  assert.equal(releaseAfterReset.status, 200);
});

test('rbac: support cannot create holds, cancel or choose retention on behalf of a subscriber', async () => {
  const hold = await call(app.base, 'POST', '/holds', users.support.token, { from_week: '2027-W04', to_week: '2027-W04', kind: 'pause' }, 'deny-hold-1');
  assert.equal(hold.status, 403);
  assert.equal(errCode(hold), 'forbidden');
  const cancel = await call(app.base, 'POST', '/subscriptions/cancel', users.support.token, { confirm: true }, 'deny-cancel-1');
  assert.equal(cancel.status, 403);
  const choose = await call(app.base, 'POST', '/retention/choose', users.support.token, { choice: 'confirm_cancel', confirm: true }, 'deny-choose-1');
  assert.equal(choose.status, 403);
  for (const res of [hold, cancel, choose]) assert.equal(res.body.detail.code, 'forbidden');
  const audit = await call(app.base, 'GET', '/audit?outcome=denied&limit=500', users.owner.token);
  assert.equal(audit.status, 200);
  const ids = new Set(audit.body.filter((a) => a.action === 'hold.create').map((a) => a.request_id));
  assert.ok(ids.has('deny-hold-1'));
  assert.ok(audit.body.some((a) => a.request_id === 'deny-cancel-1' && a.action === 'subscription.cancel' && a.actor_role === 'support'));
  assert.ok(audit.body.some((a) => a.request_id === 'deny-choose-1' && a.action === 'retention.choice' && a.actor_role === 'support'));
});

test('cancel: subscriber confirmation is mandatory and only future uncut weeks are stopped', async () => {
  const clock = await call(app.base, 'POST', '/admin/clock', users.owner.token, { now: '2027-01-11T09:00:00+00:00' }, 'clock-cancel-1');
  assert.equal(clock.status, 200);
  const noConfirm = await call(app.base, 'POST', '/subscriptions/cancel', users.sub5.token, { confirm: false });
  assert.equal(noConfirm.status, 400);
  assert.equal(errCode(noConfirm), 'confirmation_required');
  const ok = await call(app.base, 'POST', '/subscriptions/cancel', users.sub5.token, { confirm: true, reason: '订户明确确认退出' }, 'cancel-sub5');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.cancelled_order_ids.length, 7);
  const all = await call(app.base, 'GET', '/orders', users.sub5.token);
  assert.equal(all.status, 200);
  assert.equal(all.body.length, 9);
  const byWeek = Object.fromEntries(all.body.map((o) => [o.week, o]));
  assert.equal(byWeek['2027-W01'].status, 'scheduled');
  assert.equal(byWeek['2027-W02'].status, 'scheduled');
  for (const w of ['2027-W03', '2027-W04', '2027-W05', '2027-W06', '2027-W07', '2027-W08', '2027-W09']) assert.equal(byWeek[w].status, 'cancelled', w);
  const ret = await call(app.base, 'GET', '/retention/me', users.sub5.token);
  assert.equal(ret.status, 200);
  assert.equal(ret.body.subscription_status, 'cancelled');
  const reset = await call(app.base, 'POST', '/admin/clock', users.owner.token, { now: '2026-12-28T09:00:00+00:00' }, 'clock-cancel-reset');
  assert.equal(reset.status, 200);
});

test('retention: display, staff contact and subscriber choice are logged separately without preselection', async () => {
  const view = await call(app.base, 'GET', '/retention/me', users.sub6.token, undefined, 'ret-view-sub6');
  assert.equal(view.status, 200);
  assert.deepEqual(view.body.options.map((o) => o.key), ['pause', 'skip', 'change_plan', 'confirm_cancel']);
  assert.equal(view.body.default_choice, null);
  const staffView = await call(app.base, 'GET', '/retention/13', users.support.token, undefined, 'ret-view-staff');
  assert.equal(staffView.status, 200);
  assert.equal(staffView.body.subscriber_name, '阮宁');
  const contact = await call(app.base, 'POST', '/retention/13/contact', users.support.token, { channel: 'phone', note: '订户来电了解暂停规则' }, 'ret-contact-1');
  assert.equal(contact.status, 200);
  const badContact = await call(app.base, 'POST', '/retention/13/contact', users.support.token, { channel: 'phone', note: '' });
  assert.equal(badContact.status, 400);
  const remind = await call(app.base, 'POST', '/retention/13/remind', users.support.token, { note: '站内提醒：可先暂停一周' }, 'ret-remind-1');
  assert.equal(remind.status, 200);
  const notes = await call(app.base, 'GET', '/notifications/me', users.sub6.token);
  assert.equal(notes.status, 200);
  assert.ok(notes.body.some((n) => n.note.includes('可先暂停一周')));
  const choicePause = await call(app.base, 'POST', '/retention/choose', users.sub6.token, { choice: 'pause' }, 'ret-choice-pause');
  assert.equal(choicePause.status, 200);
  assert.equal(choicePause.body.logged, true);
  assert.equal(choicePause.body.cancellation, null);
  const badChoice = await call(app.base, 'POST', '/retention/choose', users.sub6.token, { choice: 'keep_forever' });
  assert.equal(badChoice.status, 400);
  const noConfirm = await call(app.base, 'POST', '/retention/choose', users.sub6.token, { choice: 'confirm_cancel', confirm: false });
  assert.equal(noConfirm.status, 400);
  assert.equal(errCode(noConfirm), 'confirmation_required');
  const cancel = await call(app.base, 'POST', '/retention/choose', users.sub6.token, { choice: 'confirm_cancel', confirm: true }, 'ret-choice-cancel');
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.logged, true);
  assert.equal(cancel.body.cancellation.cancelled_order_ids.length, 9);
  const audit = await call(app.base, 'GET', '/audit?limit=500', users.owner.token);
  assert.equal(audit.status, 200);
  const mine = audit.body.filter((a) => a.action === 'retention.view' && a.actor_role === 'subscriber');
  assert.ok(mine.some((a) => a.request_id === 'ret-view-sub6'));
  assert.ok(audit.body.some((a) => a.action === 'retention.view' && a.actor_role === 'support' && a.request_id === 'ret-view-staff'));
  assert.ok(audit.body.some((a) => a.action === 'retention.contact' && a.request_id === 'ret-contact-1'));
  assert.ok(audit.body.some((a) => a.action === 'retention.remind' && a.request_id === 'ret-remind-1'));
  assert.ok(audit.body.some((a) => a.action === 'retention.choice' && a.request_id === 'ret-choice-pause' && a.after && a.after.choice === 'pause'));
  assert.ok(audit.body.some((a) => a.action === 'retention.choice' && a.request_id === 'ret-choice-cancel' && a.after && a.after.choice === 'confirm_cancel'));
  assert.ok(audit.body.some((a) => a.action === 'subscription.cancel' && a.request_id === 'ret-choice-cancel'));
});

test('audit: log is append-only at the API surface and never stores session tokens', async () => {
  const beforeList = await call(app.base, 'GET', '/audit?limit=500', users.owner.token);
  assert.equal(beforeList.status, 200);
  assert.ok(Array.isArray(beforeList.body));
  const del = await call(app.base, 'DELETE', '/audit', users.owner.token);
  assert.ok([404, 405].includes(del.status));
  const patch = await call(app.base, 'PATCH', '/audit', users.owner.token, {});
  assert.ok([404, 405].includes(patch.status));
  const afterList = await call(app.base, 'GET', '/audit?limit=500', users.owner.token);
  assert.equal(afterList.body.length, beforeList.body.length);
  const text = JSON.stringify(afterList.body);
  for (const u of Object.values(users)) assert.equal(text.includes(u.token), false);
  for (const a of afterList.body) {
    assert.ok(a.actor_role);
    assert.ok(['allowed', 'denied'].includes(a.outcome));
    assert.ok(a.request_id);
    assert.ok(a.created_at);
  }
  assert.ok(afterList.body.some((a) => a.outcome === 'denied'));
  assert.ok(afterList.body.some((a) => a.action === 'schedule.generate'));
});
