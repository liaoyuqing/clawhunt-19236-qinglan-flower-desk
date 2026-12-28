import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { call, errCode, loginAll, startApp, targetDir } from '../lib/harness.mjs';

let app, users;
before(async () => { app = await startApp(targetDir()); users = await loginAll(app.base); });
after(async () => { if (app) await app.stop(); });

async function pick(id) { const r = await call(app.base, 'POST', '/orders/' + id + '/pick', users.florist1.token); assert.equal(r.status, 200, 'pick ' + id + ' ' + JSON.stringify(r.body)); }
async function codeFor(token, id) { const r = await call(app.base, 'GET', '/orders/' + id + '/signature-code', token); assert.equal(r.status, 200); assert.match(r.body.code, /^[0-9]{6}$/); return r.body.code; }

test('delivery: dispatcher routes only prepared orders, preserves order and can reorder stops', async () => {
  for (const id of [1, 2, 3, 10, 20, 21]) await pick(id);
  const route = await call(app.base, 'POST', '/routes', users.dispatcher.token, { week: '2027-W01', driver_id: 6, order_ids: [10, 1] }, 'route-create-1');
  assert.equal(route.status, 200);
  assert.equal(route.body.driver_name, '陈骁');
  assert.deepEqual(route.body.stops.map((s) => s.order_id), [10, 1]);
  assert.deepEqual(route.body.stops.map((s) => s.sequence), [1, 2]);
  const notReady = await call(app.base, 'POST', '/routes', users.dispatcher.token, { week: '2027-W01', driver_id: 6, order_ids: [28] });
  assert.equal(notReady.status, 409);
  assert.equal(errCode(notReady), 'order_not_ready');
  const wrongWeek = await call(app.base, 'POST', '/routes', users.dispatcher.token, { week: '2027-W01', driver_id: 6, order_ids: [2] });
  assert.equal(wrongWeek.status, 400);
  assert.equal(errCode(wrongWeek), 'week_mismatch');
  const duplicate = await call(app.base, 'POST', '/routes', users.dispatcher.token, { week: '2027-W01', driver_id: 6, order_ids: [1] });
  assert.equal(duplicate.status, 409);
  assert.equal(errCode(duplicate), 'already_routed');
  const reorder = await call(app.base, 'PATCH', '/routes/1/order', users.dispatcher.token, { order_ids: [1, 10] }, 'route-reorder-1');
  assert.equal(reorder.status, 200);
  assert.deepEqual(reorder.body.stops.map((s) => s.order_id), [1, 10]);
  const badReorder = await call(app.base, 'PATCH', '/routes/1/order', users.dispatcher.token, { order_ids: [1] });
  assert.equal(badReorder.status, 400);
  assert.equal(errCode(badReorder), 'stop_set_mismatch');
  const list = await call(app.base, 'GET', '/routes?week=2027-W01', users.dispatcher.token);
  assert.equal(list.status, 200);
  assert.equal(list.body.length, 1);
});

test('delivery: drivers only see their own routes and cannot read or depart another route', async () => {
  const mine1 = await call(app.base, 'GET', '/routes/mine', users.driver1.token);
  assert.equal(mine1.status, 200);
  assert.equal(mine1.body.length, 1);
  assert.equal(mine1.body[0].id, 1);
  const mine2 = await call(app.base, 'GET', '/routes/mine', users.driver2.token);
  assert.equal(mine2.status, 200);
  assert.equal(mine2.body.length, 0);
  const otherRead = await call(app.base, 'GET', '/routes/1', users.driver2.token, undefined, 'deny-route-read');
  assert.equal(otherRead.status, 403);
  const otherDepart = await call(app.base, 'POST', '/routes/1/depart', users.driver2.token, undefined, 'deny-route-depart');
  assert.equal(otherDepart.status, 403);
  const subRead = await call(app.base, 'GET', '/routes/1', users.sub1.token, undefined, 'deny-route-sub');
  assert.equal(subRead.status, 403);
  const driver2Orders = await call(app.base, 'GET', '/orders', users.driver2.token);
  assert.equal(driver2Orders.status, 200);
  assert.equal(driver2Orders.body.length, 0);
  const driver1Orders = await call(app.base, 'GET', '/orders', users.driver1.token);
  assert.equal(driver1Orders.status, 200);
  assert.deepEqual(driver1Orders.body.map((o) => o.id).sort((a, b) => a - b), [1, 10]);
  const driverPick = await call(app.base, 'POST', '/orders/2/pick', users.driver1.token, undefined, 'deny-pick-driver');
  assert.equal(driverPick.status, 403);
});

test('delivery: depart moves prepared orders out for delivery and a second depart is rejected', async () => {
  const depart = await call(app.base, 'POST', '/routes/1/depart', users.driver1.token, undefined, 'depart-route-1');
  assert.equal(depart.status, 200);
  assert.equal(depart.body.status, 'departed');
  assert.ok(depart.body.departed_at);
  const o1 = await call(app.base, 'GET', '/orders/1', users.sub1.token);
  const o10 = await call(app.base, 'GET', '/orders/10', users.sub2.token);
  assert.equal(o1.body.status, 'out_for_delivery');
  assert.equal(o10.body.status, 'out_for_delivery');
  assert.ok(o1.body.departed_at);
  const again = await call(app.base, 'POST', '/routes/1/depart', users.driver1.token);
  assert.equal(again.status, 409);
  assert.equal(errCode(again), 'route_departed');
  const reorderAfter = await call(app.base, 'PATCH', '/routes/1/order', users.dispatcher.token, { order_ids: [10, 1] });
  assert.equal(reorderAfter.status, 409);
  assert.equal(errCode(reorderAfter), 'route_departed');
});

test('delivery: signature code is visible only to the subscriber and wrong codes are denied and audited', async () => {
  const own = await call(app.base, 'GET', '/orders/10/signature-code', users.sub2.token);
  assert.equal(own.status, 200);
  assert.match(own.body.code, /^[0-9]{6}$/);
  const otherSub = await call(app.base, 'GET', '/orders/10/signature-code', users.sub1.token, undefined, 'deny-code-sub');
  assert.equal(otherSub.status, 403);
  const driverCode = await call(app.base, 'GET', '/orders/10/signature-code', users.driver1.token, undefined, 'deny-code-driver');
  assert.equal(driverCode.status, 403);
  const wrong = await call(app.base, 'POST', '/orders/10/deliver', users.driver1.token, { code: '000000' }, 'bad-code-1');
  assert.equal(wrong.status, 403);
  assert.equal(errCode(wrong), 'invalid_code');
  const notDelivered = await call(app.base, 'GET', '/orders/10', users.sub2.token);
  assert.equal(notDelivered.body.status, 'out_for_delivery');
  assert.equal(notDelivered.body.receipt, null);
  const audit = await call(app.base, 'GET', '/audit?outcome=denied&limit=500', users.owner.token);
  assert.ok(audit.body.some((a) => a.request_id === 'bad-code-1' && a.action === 'order.deliver' && a.outcome === 'denied'));
  assert.ok(audit.body.some((a) => a.request_id === 'deny-code-sub' && a.action === 'order.code'));
  assert.ok(audit.body.some((a) => a.request_id === 'deny-code-driver' && a.action === 'order.code'));
});

test('delivery: correct one-time code signs once with only synthetic receipt data', async () => {
  const code = await codeFor(users.sub2.token, 10);
  const ok = await call(app.base, 'POST', '/orders/10/deliver', users.driver1.token, { code }, 'deliver-10');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.status, 'delivered');
  assert.equal(ok.body.receipt.method, 'code');
  assert.equal(ok.body.receipt.received_name, '陆昭');
  assert.equal(ok.body.receipt.mark, 'QINGLAN-DEMO-MARK');
  assert.ok(ok.body.receipt.received_at);
  const second = await call(app.base, 'POST', '/orders/10/deliver', users.driver1.token, { code });
  assert.equal(second.status, 409);
  assert.equal(errCode(second), 'not_out_for_delivery');
  const confirm = await call(app.base, 'POST', '/orders/10/confirm', users.sub2.token, { confirmed: true });
  assert.equal(confirm.status, 409);
  const detail = await call(app.base, 'GET', '/orders/10', users.sub2.token);
  assert.equal(detail.body.status, 'delivered');
  assert.equal(detail.body.receipt.received_name, '陆昭');
  assert.equal(Object.keys(detail.body.receipt).includes('signature_code'), false);
});

test('delivery: concurrent driver code and subscriber confirmation allow exactly one signature', async () => {
  const code = await codeFor(users.sub1.token, 1);
  const calls = [
    call(app.base, 'POST', '/orders/1/deliver', users.driver1.token, { code }, 'race-deliver-1'),
    call(app.base, 'POST', '/orders/1/confirm', users.sub1.token, { confirmed: true }, 'race-confirm-1'),
    call(app.base, 'POST', '/orders/1/deliver', users.driver1.token, { code }, 'race-deliver-2'),
    call(app.base, 'POST', '/orders/1/confirm', users.sub1.token, { confirmed: true }, 'race-confirm-2'),
    call(app.base, 'POST', '/orders/1/deliver', users.driver1.token, { code }, 'race-deliver-3'),
  ];
  const responses = await Promise.all(calls);
  const ok = responses.filter((r) => r.status === 200);
  const conflict = responses.filter((r) => r.status === 409);
  assert.equal(ok.length, 1);
  assert.equal(conflict.length, 4);
  const detail = await call(app.base, 'GET', '/orders/1', users.sub1.token);
  assert.equal(detail.body.status, 'delivered');
  assert.ok(detail.body.receipt);
});

test('delivery: reject and reschedule need reasons; dispatcher redelivers the same weekly order without creating a new one', async () => {
  const route2 = await call(app.base, 'POST', '/routes', users.dispatcher.token, { week: '2027-W02', driver_id: 6, order_ids: [20, 2] }, 'route-create-2');
  assert.equal(route2.status, 200);
  const depart2 = await call(app.base, 'POST', '/routes/2/depart', users.driver1.token);
  assert.equal(depart2.status, 200);
  const emptyReason = await call(app.base, 'POST', '/orders/20/reject', users.driver1.token, { reason: '' });
  assert.equal(emptyReason.status, 400);
  assert.equal(errCode(emptyReason), 'reason_required');
  const reject = await call(app.base, 'POST', '/orders/20/reject', users.driver1.token, { reason: '订户临时不在' }, 'reject-20');
  assert.equal(reject.status, 200);
  assert.equal(reject.body.status, 'rejected');
  assert.equal(reject.body.status_reason, '订户临时不在');
  const notRedelivered = await call(app.base, 'POST', '/orders/20/deliver', users.driver1.token, { code: '123456' });
  assert.equal(notRedelivered.status, 409);
  const redeliverForbidden = await call(app.base, 'POST', '/orders/20/redeliver', users.driver1.token, { reason: '越权补送' }, 'deny-redeliver-driver');
  assert.equal(redeliverForbidden.status, 403);
  const redeliver = await call(app.base, 'POST', '/orders/20/redeliver', users.dispatcher.token, { reason: '重新预约送达' }, 'redeliver-20');
  assert.equal(redeliver.status, 200);
  assert.equal(redeliver.body.id, 20);
  assert.equal(redeliver.body.week, '2027-W02');
  assert.equal(redeliver.body.status, 'out_for_delivery');
  const code20 = await codeFor(users.sub3.token, 20);
  const deliver20 = await call(app.base, 'POST', '/orders/20/deliver', users.driver1.token, { code: code20 });
  assert.equal(deliver20.status, 200);
  assert.equal(deliver20.body.status, 'delivered');
  const resched = await call(app.base, 'POST', '/orders/2/reschedule', users.driver1.token, { reason: '订户改约到下周同一路线' }, 'resched-2');
  assert.equal(resched.status, 200);
  assert.equal(resched.body.status, 'rescheduled');
  assert.equal(resched.body.status_reason, '订户改约到下周同一路线');
  const redeliver2 = await call(app.base, 'POST', '/orders/2/redeliver', users.dispatcher.token, { reason: '改约后补送' });
  assert.equal(redeliver2.status, 200);
  const confirm2 = await call(app.base, 'POST', '/orders/2/confirm', users.sub1.token, { confirmed: true });
  assert.equal(confirm2.status, 200);
  assert.equal(confirm2.body.status, 'delivered');
  assert.equal(confirm2.body.receipt.method, 'confirm');
  assert.equal(confirm2.body.id, 2);
  assert.equal(confirm2.body.week, '2027-W02');
  const sub3Orders = await call(app.base, 'GET', '/orders', users.sub3.token);
  assert.equal(sub3Orders.body.length, 9);
  assert.equal(sub3Orders.body.filter((o) => o.week === '2027-W02').length, 1);
  const sub1Orders = await call(app.base, 'GET', '/orders', users.sub1.token);
  assert.equal(sub1Orders.body.length, 9);
  const redeliverDelivered = await call(app.base, 'POST', '/orders/2/redeliver', users.dispatcher.token, { reason: '已签收再补送' });
  assert.equal(redeliverDelivered.status, 409);
  assert.equal(errCode(redeliverDelivered), 'order_not_rejected');
});

test('delivery: delivery validation rejects missing confirmation, cross-subscriber confirmation and other drivers', async () => {
  const route3 = await call(app.base, 'POST', '/routes', users.dispatcher.token, { week: '2027-W03', driver_id: 6, order_ids: [21, 3] }, 'route-create-3');
  assert.equal(route3.status, 200);
  const depart3 = await call(app.base, 'POST', '/routes/3/depart', users.driver1.token);
  assert.equal(depart3.status, 200);
  const noConfirm = await call(app.base, 'POST', '/orders/3/confirm', users.sub1.token, { confirmed: false });
  assert.equal(noConfirm.status, 400);
  assert.equal(errCode(noConfirm), 'confirmation_required');
  const otherConfirm = await call(app.base, 'POST', '/orders/3/confirm', users.sub2.token, { confirmed: true }, 'deny-confirm-other');
  assert.equal(otherConfirm.status, 403);
  const otherDriver = await call(app.base, 'POST', '/orders/3/deliver', users.driver2.token, { code: '123456' }, 'deny-deliver-driver2');
  assert.equal(otherDriver.status, 403);
  const confirm = await call(app.base, 'POST', '/orders/3/confirm', users.sub1.token, { confirmed: true });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.body.status, 'delivered');
  const code21 = await codeFor(users.sub3.token, 21);
  const deliver21 = await call(app.base, 'POST', '/orders/21/deliver', users.driver1.token, { code: code21 });
  assert.equal(deliver21.status, 200);
  const audit = await call(app.base, 'GET', '/audit?outcome=denied&limit=500', users.owner.token);
  assert.equal(audit.status, 200);
  assert.ok(audit.body.some((a) => a.request_id === 'deny-confirm-other' && a.action === 'order.confirm'));
  assert.ok(audit.body.some((a) => a.request_id === 'deny-deliver-driver2' && a.action === 'order.deliver'));
});
