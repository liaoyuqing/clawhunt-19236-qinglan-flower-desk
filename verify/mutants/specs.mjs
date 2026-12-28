export const specs = [
  {
    id: 'm1-duplicate-generation',
    defect: 'remove the subscriber/week unique constraint and always INSERT on generation',
    files: ['api-scheduling.test.mjs'],
    patches: [
      { file: 'api/app/db.py', find: ', UNIQUE (subscriber_id, week)', replace: '' },
      { file: 'api/app/service.py', find: '            if o is None:\n                cur = conn.execute("INSERT INTO week_orders', replace: '            if True:\n                cur = conn.execute("INSERT INTO week_orders' },
    ],
  },
  {
    id: 'm2-hold-ignored',
    defect: 'generation ignores pause/skip holds and issues orders for held weeks',
    files: ['api-scheduling.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '            if held:\n                continue\n            if cutoff <= now_dt:', replace: '            if False:\n                continue\n            if cutoff <= now_dt:' },
    ],
  },
  {
    id: 'm3-support-can-hold',
    defect: 'support is allowed to create a pause/skip hold on behalf of a subscriber',
    files: ['api-scheduling.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '    require_role(conn, user, ("subscriber",), "hold.create", "schedule", None, request_id)', replace: '    require_role(conn, user, ("subscriber", "support"), "hold.create", "schedule", None, request_id)' },
    ],
  },
  {
    id: 'm4-oversell',
    defect: 'pick path drops shortage and conditional stock guard so concurrent picks oversell and go negative',
    files: ['api-inventory.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '            if available < item["qty"]:\n                shortages.append({"flower_id": item["flower_id"], "name": item["name"], "required": item["qty"], "available": available})', replace: '            if False:\n                shortages.append({"flower_id": item["flower_id"], "name": item["name"], "required": item["qty"], "available": available})' },
      { file: 'api/app/service.py', find: '                take = min(remaining, b["available_qty"])\n                cur = conn.execute("UPDATE batches SET available_qty = available_qty - ? WHERE id = ? AND available_qty >= ? AND status = \'ok\'", (take, b["id"], take))', replace: '                take = remaining\n                cur = conn.execute("UPDATE batches SET available_qty = available_qty - ? WHERE id = ?", (take, b["id"]))' },
    ],
  },
  {
    id: 'm5-waste-no-ledger',
    defect: 'waste changes the batch balance without appending a stock ledger row',
    files: ['api-inventory.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '        conn.execute("INSERT INTO stock_ledger (batch_id, flower_id, delta, kind, reason, order_id, actor_id, created_at) VALUES (?, ?, ?, \'waste\', ?, NULL, ?, ?)", (batch_id, b["flower_id"], -qty, reason.strip(), user["id"], now_s))', replace: '        pass' },
    ],
  },
  {
    id: 'm6-driver-reads-other-route',
    defect: 'route detail omits the driver ownership check',
    files: ['api-delivery.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '    if user["role"] == "driver" and row["driver_id"] != user["id"]:\n        deny(conn, user, "route.read", "route", route_id, request_id)', replace: '    if False:\n        deny(conn, user, "route.read", "route", route_id, request_id)' },
    ],
  },
  {
    id: 'm7-duplicate-signature',
    defect: 'delivery drops the one-time state guard and upserts receipts so a weekly order can be signed twice',
    files: ['api-delivery.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '    cur = conn.execute("UPDATE week_orders SET status = \'delivered\', status_reason = NULL, delivered_at = ? WHERE id = ? AND status = \'out_for_delivery\'", (now_s, order_row["id"]))', replace: '    cur = conn.execute("UPDATE week_orders SET status = \'delivered\', status_reason = NULL, delivered_at = ? WHERE id = ?", (now_s, order_row["id"]))' },
      { file: 'api/app/service.py', find: '        conn.execute("INSERT INTO receipts (order_id, subscriber_id, received_name, received_at, method, mark) VALUES (?, ?, ?, ?, ?, ?)"', replace: '        conn.execute("INSERT OR REPLACE INTO receipts (order_id, subscriber_id, received_name, received_at, method, mark) VALUES (?, ?, ?, ?, ?, ?)"' },
      { file: 'api/app/service.py', find: '    if row["status"] != "out_for_delivery":\n        fail(409, "not_out_for_delivery", "周单尚未出发")\n    stored = conn.execute("SELECT signature_code FROM week_orders WHERE id = ?", (order_id,)).fetchone()["signature_code"]', replace: '    stored = conn.execute("SELECT signature_code FROM week_orders WHERE id = ?", (order_id,)).fetchone()["signature_code"]' },
      { file: 'api/app/service.py', find: '    with tx(conn):\n        row = _order_row(conn, order_id)\n        if row["status"] != "out_for_delivery":\n            fail(409, "already_signed", "该周单已签收或状态已变化")\n        _complete_delivery(conn, user, row, method, request_id)\n        audit(conn, user, "order.deliver"', replace: '    with tx(conn):\n        row = _order_row(conn, order_id)\n        _complete_delivery(conn, user, row, method, request_id)\n        audit(conn, user, "order.deliver"' },
    ],
  },
  {
    id: 'm8-gift-leak',
    defect: 'gift card detail drops recipient/status visibility checks',
    files: ['api-gifts.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: '    visible = row["sender_id"] == user["id"] or (row["recipient_id"] == user["id"] and row["status"] == "sent")', replace: '    visible = True' },
    ],
  },
  {
    id: 'm9-denied-not-audited',
    defect: 'authorization denials return 403 but leave no audit entry',
    files: ['api-scheduling.test.mjs'],
    patches: [
      { file: 'api/app/service.py', find: 'def deny(conn, user, action, object_type, object_id, request_id, message="当前角色或资源归属不允许该操作"):\n    audit(conn, user, action, object_type, object_id, request_id, outcome="denied", after={"reason": message})\n    fail(403, "forbidden", message)', replace: 'def deny(conn, user, action, object_type, object_id, request_id, message="当前角色或资源归属不允许该操作"):\n    fail(403, "forbidden", message)' },
    ],
  },
];
