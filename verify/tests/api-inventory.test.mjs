import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { call, errCode, loginAll, startApp, targetDir } from '../lib/harness.mjs';

let app, users;
before(async () => { app = await startApp(targetDir()); users = await loginAll(app.base); });
after(async () => { if (app) await app.stop(); });

async function inventory() { const r = await call(app.base, 'GET', '/inventory', users.florist1.token); assert.equal(r.status, 200); return r.body; }
async function ledger() { const r = await call(app.base, 'GET', '/inventory/ledger', users.florist1.token); assert.equal(r.status, 200); return r.body; }
function qty(inv, batchNo) { const b = inv.batches.find((x) => x.batch_no === batchNo); return b ? b.available_qty : null; }

test('inventory: picking deducts expiry-first and the same weekly order posts only once', async () => {
  const inv0 = await inventory();
  assert.equal(qty(inv0, 'R-2701'), 200);
  assert.equal(qty(inv0, 'R-2702'), 120);
  assert.equal(qty(inv0, 'R-2703'), 60);
  const rose0 = inv0.flowers.find((f) => f.id === 1).available;
  assert.equal(rose0, 320);
  const led0 = await ledger();
  const pick = await call(app.base, 'POST', '/orders/1/pick', users.florist1.token, undefined, 'pick-order-1');
  assert.equal(pick.status, 200);
  assert.equal(pick.body.status, 'prepared');
  assert.equal(pick.body.picked.length, 3);
  const roseLine = pick.body.picked.find((p) => p.flower_id === 1);
  assert.equal(roseLine.qty, 3);
  assert.equal(roseLine.batches[0].batch_id, 1);
  const inv1 = await inventory();
  assert.equal(qty(inv1, 'R-2701'), 197);
  assert.equal(qty(inv1, 'E-2701'), 78);
  assert.equal(qty(inv1, 'S-2701'), 29);
  const led1 = await ledger();
  assert.equal(led1.length, led0.length + 3);
  assert.ok(led1.filter((l) => l.order_id === 1 && l.kind === 'pick').every((l) => l.delta < 0 && l.actor_name === '苏棠'));
  const order = await call(app.base, 'GET', '/orders/1', users.florist1.token);
  assert.equal(order.body.status, 'prepared');
  assert.equal(order.body.prepared_at !== null, true);
  const again = await call(app.base, 'POST', '/orders/1/pick', users.florist1.token);
  assert.equal(again.status, 409);
  assert.equal(errCode(again), 'already_prepared');
  const inv2 = await inventory();
  assert.equal(qty(inv2, 'R-2701'), 197);
  const led2 = await ledger();
  assert.equal(led2.length, led1.length);
});

test('inventory: insufficient stock rolls back the whole pick and lists every missing item', async () => {
  const waste = await call(app.base, 'POST', '/inventory/waste', users.florist1.token, { batch_id: 13, qty: 25, reason: '受潮报废' }, 'waste-winter');
  assert.equal(waste.status, 200);
  assert.equal(waste.body.available_qty, 0);
  const inv0 = await inventory();
  const led0 = await ledger();
  const order0 = await call(app.base, 'GET', '/orders/19', users.florist1.token);
  assert.equal(order0.body.status, 'scheduled');
  const pick = await call(app.base, 'POST', '/orders/19/pick', users.florist1.token, undefined, 'pick-short');
  assert.equal(pick.status, 409);
  assert.equal(errCode(pick), 'insufficient_stock');
  const shortage = pick.body.detail.shortages.find((s) => s.flower_id === 10);
  assert.ok(shortage);
  assert.equal(shortage.required, 1);
  assert.equal(shortage.available, 0);
  const inv1 = await inventory();
  assert.equal(inv1.batches.length, inv0.batches.length);
  for (const b of inv0.batches) assert.equal(qty(inv1, b.batch_no), b.available_qty, b.batch_no);
  const led1 = await ledger();
  assert.equal(led1.length, led0.length);
  const order1 = await call(app.base, 'GET', '/orders/19', users.florist1.token);
  assert.equal(order1.body.status, 'scheduled');
  assert.equal(order1.body.prepared_at, null);
});

test('inventory: waste and adjustment require a reason, append ledger rows and never rewrite history', async () => {
  const noReason = await call(app.base, 'POST', '/inventory/waste', users.florist1.token, { batch_id: 13, qty: 1, reason: '' });
  assert.equal(noReason.status, 400);
  assert.equal(errCode(noReason), 'reason_required');
  const tooMuch = await call(app.base, 'POST', '/inventory/waste', users.florist1.token, { batch_id: 13, qty: 1, reason: '多余损耗' });
  assert.equal(tooMuch.status, 409);
  assert.equal(errCode(tooMuch), 'insufficient_batch');
  const adj = await call(app.base, 'POST', '/inventory/adjust', users.florist1.token, { batch_id: 13, delta: 5, reason: '盘盈补录' }, 'adjust-winter');
  assert.equal(adj.status, 200);
  assert.equal(adj.body.available_qty, 5);
  const neg = await call(app.base, 'POST', '/inventory/adjust', users.florist1.token, { batch_id: 13, delta: -100, reason: '盘亏' });
  assert.equal(neg.status, 409);
  assert.equal(errCode(neg), 'negative_stock');
  const adjNoReason = await call(app.base, 'POST', '/inventory/adjust', users.florist1.token, { batch_id: 13, delta: 1, reason: '   ' });
  assert.equal(adjNoReason.status, 400);
  const led = await ledger();
  const wasteRow = led.find((l) => l.kind === 'waste' && l.batch_id === 13 && l.delta === -25);
  assert.ok(wasteRow);
  assert.equal(wasteRow.reason, '受潮报废');
  const adjRow = led.find((l) => l.kind === 'adjustment' && l.batch_id === 13 && l.delta === 5);
  assert.ok(adjRow);
  assert.equal(adjRow.reason, '盘盈补录');
  const inv = await inventory();
  assert.equal(qty(inv, 'W-2701'), 5);
});

test('inventory: fresh inbound makes a blocked-by-stock order pickable, while expired and blocked batches stay excluded', async () => {
  const inb = await call(app.base, 'POST', '/inventory/inbound', users.florist1.token, { flower_id: 10, batch_no: 'W-2702', expires_on: '2027-02-15', qty: 10, reason: '节前补货' }, 'inbound-winter');
  assert.equal(inb.status, 200);
  assert.equal(inb.body.available_qty, 10);
  const dup = await call(app.base, 'POST', '/inventory/inbound', users.florist1.token, { flower_id: 10, batch_no: 'W-2702', expires_on: '2027-02-15', qty: 3, reason: '重复单' });
  assert.equal(dup.status, 409);
  assert.equal(errCode(dup), 'duplicate_batch');
  const zero = await call(app.base, 'POST', '/inventory/inbound', users.florist1.token, { flower_id: 10, batch_no: 'W-2703', expires_on: '2027-02-15', qty: 0, reason: '无效' });
  assert.equal(zero.status, 400);
  const pick = await call(app.base, 'POST', '/orders/19/pick', users.florist1.token, undefined, 'pick-order-19');
  assert.equal(pick.status, 200);
  const winterLine = pick.body.picked.find((p) => p.flower_id === 10);
  assert.equal(winterLine.qty, 1);
  assert.ok(winterLine.batches.every((b) => b.batch_id !== 11));
  const inv = await inventory();
  assert.equal(qty(inv, 'W-2700'), 40);
  assert.equal(qty(inv, 'W-2701'), 4);
  assert.equal(qty(inv, 'W-2702'), 10);
  const order = await call(app.base, 'GET', '/orders/19', users.florist1.token);
  assert.equal(order.body.status, 'prepared');
});

test('inventory: every batch balance equals the sum of its immutable ledger rows', async () => {
  const adj = await call(app.base, 'POST', '/inventory/adjust', users.florist1.token, { batch_id: 13, delta: 3, reason: '盘盈复核' });
  assert.equal(adj.status, 200);
  const inv = await inventory();
  const led = await ledger();
  for (const b of inv.batches) {
    const sum = led.filter((l) => l.batch_id === b.id).reduce((n, l) => n + l.delta, 0);
    assert.equal(sum, b.available_qty, b.batch_no);
    assert.ok(b.available_qty >= 0, b.batch_no);
  }
});

test('inventory: concurrent picking cannot oversell the last batches', async () => {
  const waste = await call(app.base, 'POST', '/inventory/waste', users.florist1.token, { batch_id: 10, qty: 50, reason: '清仓盘点' }, 'waste-daisy');
  assert.equal(waste.status, 200);
  assert.equal(waste.body.available_qty, 0);
  const inb = await call(app.base, 'POST', '/inventory/inbound', users.florist1.token, { flower_id: 9, batch_no: 'D-2702', expires_on: '2027-03-01', qty: 10, reason: '小雏菊补货' }, 'inbound-daisy');
  assert.equal(inb.status, 200);
  const orderIds = [10, 11, 12, 13, 46, 47, 48, 49];
  const responses = await Promise.all(orderIds.map((id, i) => call(app.base, 'POST', '/orders/' + id + '/pick', users.florist1.token, undefined, 'pick-race-' + i)));
  const ok = responses.filter((r) => r.status === 200);
  const fail = responses.filter((r) => r.status === 409 && errCode(r) === 'insufficient_stock');
  assert.equal(ok.length, 5);
  assert.equal(fail.length, 3);
  const inv = await inventory();
  assert.equal(qty(inv, 'D-2702'), 0);
  for (const b of inv.batches) assert.ok(b.available_qty >= 0, b.batch_no);
  const led = await ledger();
  const used = led.filter((l) => l.batch_no === 'D-2702' && l.kind === 'pick').reduce((n, l) => n + l.delta, 0);
  assert.equal(used, -10);
  const orders = await call(app.base, 'GET', '/orders', users.owner.token);
  const preparedIds = orders.body.filter((o) => o.status === 'prepared').map((o) => o.id);
  assert.equal(orderIds.filter((id) => preparedIds.includes(id)).length, 5);
  const okIds = orderIds.filter((id, i) => responses[i].status === 200);
  const repick = await call(app.base, 'POST', '/orders/' + okIds[0] + '/pick', users.florist1.token);
  assert.equal(repick.status, 409);
  assert.equal(errCode(repick), 'already_prepared');
});

test('rbac: only florists may post stock movements and named roles may read inventory', async () => {
  const subPick = await call(app.base, 'POST', '/orders/2/pick', users.sub1.token, undefined, 'deny-pick-sub');
  assert.equal(subPick.status, 403);
  const supportInb = await call(app.base, 'POST', '/inventory/inbound', users.support.token, { flower_id: 1, batch_no: 'X-1', expires_on: '2027-03-01', qty: 1, reason: '越权' }, 'deny-inbound-support');
  assert.equal(supportInb.status, 403);
  const ownerInb = await call(app.base, 'POST', '/inventory/inbound', users.owner.token, { flower_id: 1, batch_no: 'X-2', expires_on: '2027-03-01', qty: 1, reason: '越权' }, 'deny-inbound-owner');
  assert.equal(ownerInb.status, 403);
  const dispatcherInv = await call(app.base, 'GET', '/inventory', users.dispatcher.token, undefined, 'deny-inv-dispatcher');
  assert.equal(dispatcherInv.status, 403);
  const supportLedger = await call(app.base, 'GET', '/inventory/ledger', users.support.token, undefined, 'deny-ledger-support');
  assert.equal(supportLedger.status, 403);
  const audit = await call(app.base, 'GET', '/audit?outcome=denied&limit=500', users.owner.token);
  assert.equal(audit.status, 200);
  for (const action of ['inventory.pick', 'inventory.inbound', 'inventory.read']) {
    assert.ok(audit.body.some((a) => a.action === action), action);
  }
  assert.ok(audit.body.some((a) => a.request_id === 'deny-pick-sub'));
});
