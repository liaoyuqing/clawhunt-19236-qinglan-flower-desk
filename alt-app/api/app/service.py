import json, secrets, sqlite3
from fastapi import HTTPException
from . import db
from .db import tx, iso, now_utc, business_now, parse_dt, week_cutoff, week_delivery_date, WEEKS, DESIGNS, signature_code_for

RETENTION_OPTIONS = [
    {"key": "pause", "label": "暂停配送"},
    {"key": "skip", "label": "跳过本周"},
    {"key": "change_plan", "label": "更换方案"},
    {"key": "confirm_cancel", "label": "确认退出"},
]
GIFT_DESIGNS = list(DESIGNS)

def fail(status: int, code: str, message: str, **extra):
    detail = {"code": code, "message": message}
    detail.update(extra)
    raise HTTPException(status_code=status, detail=detail)

def _json(value):
    if value is None:
        return None
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)

def audit(conn, user, action, object_type, object_id, request_id, before=None, after=None, outcome="allowed"):
    actor_id = user["id"] if user else None
    actor_role = user["role"] if user else "system"
    conn.execute(
        "INSERT INTO audit_log (actor_id, actor_role, action, object_type, object_id, before_json, after_json, outcome, request_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (actor_id, actor_role, action, object_type, object_id, _json(before), _json(after), outcome, request_id or "local", iso(now_utc())),
    )

def deny(conn, user, action, object_type, object_id, request_id, message="当前角色或资源归属不允许该操作"):
    audit(conn, user, action, object_type, object_id, request_id, outcome="denied", after={"reason": message})
    fail(403, "forbidden", message)

def require_role(conn, user, roles, action, object_type, object_id, request_id):
    if user["role"] not in roles:
        deny(conn, user, action, object_type, object_id, request_id)

def public_user(row):
    return {"id": row["id"], "username": row["username"], "display_name": row["display_name"], "role": row["role"]}

def login(conn, username, password):
    row = conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    if not row or row["password_hash"] != db.hash_password(password):
        fail(401, "invalid_credentials", "用户名或密码不正确")
    token = secrets.token_urlsafe(24)
    conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, row["id"], iso(now_utc())))
    return {"token": token, "user": public_user(row)}

def logout(conn, token):
    conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
    return {"ok": True}

def user_by_token(conn, token):
    if not token:
        return None
    row = conn.execute("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?", (token,)).fetchone()
    return dict(row) if row else None

def list_plans(conn):
    rows = conn.execute("SELECT id, name, price_cents, description FROM plans ORDER BY id").fetchall()
    return [dict(r) for r in rows]

def meta(conn):
    now = business_now(conn)
    return {"weeks": list(WEEKS), "business_now": iso(now), "cutoffs": {w: iso(week_cutoff(w)) for w in WEEKS}, "now": iso(now_utc())}

def list_users(conn, user, role, request_id):
    if role == "subscriber":
        pass
    elif role == "driver":
        require_role(conn, user, ("dispatcher", "owner"), "users.list", "user", None, request_id)
    elif role is None:
        require_role(conn, user, ("owner",), "users.list", "user", None, request_id)
    else:
        require_role(conn, user, ("owner",), "users.list", "user", None, request_id)
    if role:
        rows = conn.execute("SELECT id, display_name, role FROM users WHERE role = ? ORDER BY id", (role,)).fetchall()
    else:
        rows = conn.execute("SELECT id, display_name, role FROM users ORDER BY id").fetchall()
    return [dict(r) for r in rows]

def set_clock(conn, user, value, request_id):
    require_role(conn, user, ("owner",), "admin.clock", "setting", None, request_id)
    try:
        dt = parse_dt(value)
    except Exception:
        fail(400, "invalid_time", "时间格式需为带时区的 ISO 8601")
    with tx(conn):
        old = db.get_setting(conn, "business_now")
        conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('business_now', ?)", (iso(dt),))
        audit(conn, user, "admin.clock", "setting", None, request_id, before={"business_now": old}, after={"business_now": iso(dt)})
    return {"business_now": iso(dt)}

ORDER_SELECT = """SELECT o.id, o.subscriber_id, o.subscription_id, o.plan_id, o.week, o.delivery_date, o.status, o.status_reason, o.created_at, o.prepared_at, o.departed_at, o.delivered_at, u.display_name AS subscriber_name, p.name AS plan_name, p.price_cents AS plan_price_cents, (SELECT rs.route_id FROM route_stops rs WHERE rs.order_id = o.id) AS route_id FROM week_orders o JOIN users u ON u.id = o.subscriber_id JOIN plans p ON p.id = o.plan_id """

def _order_row(conn, order_id):
    row = conn.execute(ORDER_SELECT + "WHERE o.id = ?", (order_id,)).fetchone()
    if not row:
        fail(404, "order_not_found", "周单不存在")
    return row

def _order_dict(conn, row):
    d = {
        "id": row["id"], "subscriber_id": row["subscriber_id"], "subscriber_name": row["subscriber_name"],
        "subscription_id": row["subscription_id"], "plan_id": row["plan_id"], "plan_name": row["plan_name"],
        "plan_price_cents": row["plan_price_cents"], "week": row["week"], "delivery_date": row["delivery_date"],
        "status": row["status"], "status_reason": row["status_reason"], "route_id": row["route_id"],
        "created_at": row["created_at"], "prepared_at": row["prepared_at"], "departed_at": row["departed_at"],
        "delivered_at": row["delivered_at"],
    }
    r = conn.execute("SELECT order_id, subscriber_id, received_name, received_at, method, mark FROM receipts WHERE order_id = ?", (row["id"],)).fetchone()
    d["receipt"] = dict(r) if r else None
    return d

def _driver_assigned(conn, user_id, order_id):
    row = conn.execute("SELECT rt.driver_id FROM route_stops rs JOIN routes rt ON rt.id = rs.route_id WHERE rs.order_id = ?", (order_id,)).fetchone()
    return bool(row and row["driver_id"] == user_id)

def _can_read_order(conn, user, row):
    role = user["role"]
    if role == "subscriber":
        return row["subscriber_id"] == user["id"]
    if role == "driver":
        return _driver_assigned(conn, user["id"], row["id"])
    return True

def list_orders(conn, user, week=None, status=None):
    sql = ORDER_SELECT + "WHERE 1 = 1 "
    params = []
    if user["role"] == "subscriber":
        sql += "AND o.subscriber_id = ? "
        params.append(user["id"])
    elif user["role"] == "driver":
        sql += "AND o.id IN (SELECT rs.order_id FROM route_stops rs JOIN routes rt ON rt.id = rs.route_id WHERE rt.driver_id = ?) "
        params.append(user["id"])
    if week:
        sql += "AND o.week = ? "
        params.append(week)
    if status:
        sql += "AND o.status = ? "
        params.append(status)
    sql += "ORDER BY o.week, o.subscriber_id, o.id"
    rows = conn.execute(sql, params).fetchall()
    return [_order_dict(conn, r) for r in rows]

def get_order(conn, user, order_id, request_id):
    row = _order_row(conn, order_id)
    if not _can_read_order(conn, user, row):
        deny(conn, user, "order.read", "order", order_id, request_id)
    return _order_dict(conn, row)

def signature_code(conn, user, order_id, request_id):
    row = _order_row(conn, order_id)
    if user["role"] != "subscriber" or row["subscriber_id"] != user["id"]:
        deny(conn, user, "order.code", "order", order_id, request_id)
    if row["status"] != "out_for_delivery":
        fail(409, "not_out_for_delivery", "周单尚未出发，签收码暂不可用")
    return {"order_id": order_id, "code": conn.execute("SELECT signature_code FROM week_orders WHERE id = ?", (order_id,)).fetchone()["signature_code"]}

def pick_order(conn, user, order_id, request_id):
    require_role(conn, user, ("florist",), "inventory.pick", "order", order_id, request_id)
    with tx(conn):
        row = _order_row(conn, order_id)
        if row["status"] != "scheduled":
            fail(409, "already_prepared" if row["status"] == "prepared" else "order_not_pickable", "该周单当前状态不可配料")
        items = conn.execute("SELECT pi.flower_id, pi.qty, f.name FROM plan_items pi JOIN flowers f ON f.id = pi.flower_id WHERE pi.plan_id = ? ORDER BY pi.flower_id", (row["plan_id"],)).fetchall()
        today = business_now(conn).date().isoformat()
        now_s = iso(business_now(conn))
        shortages = []
        for item in items:
            total = conn.execute("SELECT COALESCE(SUM(available_qty), 0) AS total FROM batches WHERE flower_id = ? AND status = 'ok' AND expires_on >= ?", (item["flower_id"], today)).fetchone()["total"]
            if total < item["qty"]:
                shortages.append({"flower_id": item["flower_id"], "name": item["name"], "required": item["qty"], "available": total})
        if shortages:
            fail(409, "insufficient_stock", "花材不足，整单未过账", shortages=shortages)
        picked = []
        for item in items:
            remaining = item["qty"]
            used = []
            rows = conn.execute("SELECT id, available_qty FROM batches WHERE flower_id = ? AND status = 'ok' AND expires_on >= ? AND available_qty > 0 ORDER BY expires_on, id", (item["flower_id"], today)).fetchall()
            for b in rows:
                if remaining <= 0:
                    break
                take = min(remaining, b["available_qty"])
                cur = conn.execute("UPDATE batches SET available_qty = available_qty - ? WHERE id = ? AND available_qty = ? AND status = 'ok'", (take, b["id"], b["available_qty"]))
                if cur.rowcount != 1:
                    fail(409, "insufficient_stock", "并发领用导致库存变化，整单已回滚", shortages=[{"flower_id": item["flower_id"], "name": item["name"], "required": item["qty"], "available": 0}])
                conn.execute("INSERT INTO stock_ledger (batch_id, flower_id, delta, kind, reason, order_id, actor_id, created_at) VALUES (?, ?, ?, 'pick', ?, ?, ?, ?)", (b["id"], item["flower_id"], -take, "周单配料领用", order_id, user["id"], now_s))
                used.append({"batch_id": b["id"], "qty": take})
                remaining -= take
            picked.append({"flower_id": item["flower_id"], "name": item["name"], "qty": item["qty"], "batches": used})
        try:
            conn.execute("INSERT INTO pick_tasks (order_id, actor_id, created_at) VALUES (?, ?, ?)", (order_id, user["id"], now_s))
        except sqlite3.IntegrityError:
            fail(409, "already_prepared", "该周单已过账")
        cur = conn.execute("UPDATE week_orders SET status = 'prepared', status_reason = NULL, prepared_at = ? WHERE id = ? AND status = 'scheduled'", (now_s, order_id))
        if cur.rowcount != 1:
            fail(409, "order_not_pickable", "该周单状态已变化")
        audit(conn, user, "inventory.pick", "order", order_id, request_id, after={"order_id": order_id, "status": "prepared", "lines": len(picked)})
    return {"order_id": order_id, "status": "prepared", "picked": picked}

def list_inventory(conn, user, request_id):
    require_role(conn, user, ("florist", "owner"), "inventory.read", "inventory", None, request_id)
    today = business_now(conn).date().isoformat()
    rows = conn.execute("SELECT b.id, b.flower_id, f.name AS flower_name, f.unit, b.batch_no, b.expires_on, b.received_qty, b.available_qty, b.status, b.created_at FROM batches b JOIN flowers f ON f.id = b.flower_id ORDER BY b.flower_id, b.expires_on, b.id").fetchall()
    batches = []
    for r in rows:
        d = dict(r)
        d["usable"] = d["status"] == "ok" and d["expires_on"] >= today
        batches.append(d)
    flowers = []
    for f in conn.execute("SELECT id, name, unit FROM flowers ORDER BY id").fetchall():
        usable = [b for b in batches if b["flower_id"] == f["id"] and b["usable"]]
        flowers.append({"id": f["id"], "name": f["name"], "unit": f["unit"], "available": sum(b["available_qty"] for b in usable), "batch_count": len(usable)})
    return {"today": today, "flowers": flowers, "batches": batches}

def inventory_ledger(conn, user, request_id):
    require_role(conn, user, ("florist", "owner"), "inventory.read", "ledger", None, request_id)
    rows = conn.execute("SELECT l.id, l.batch_id, b.batch_no, l.flower_id, f.name AS flower_name, l.delta, l.kind, l.reason, l.order_id, l.actor_id, u.display_name AS actor_name, l.created_at FROM stock_ledger l JOIN flowers f ON f.id = l.flower_id JOIN users u ON u.id = l.actor_id LEFT JOIN batches b ON b.id = l.batch_id ORDER BY l.id DESC LIMIT 500").fetchall()
    return [dict(r) for r in rows]

def inbound(conn, user, flower_id, batch_no, expires_on, qty, reason, request_id):
    require_role(conn, user, ("florist",), "inventory.inbound", "batch", None, request_id)
    if qty <= 0:
        fail(400, "invalid_qty", "到货数量必须大于 0")
    if not reason or not reason.strip():
        fail(400, "reason_required", "到货需填写原因")
    if not conn.execute("SELECT 1 FROM flowers WHERE id = ?", (flower_id,)).fetchone():
        fail(404, "flower_not_found", "花材不存在")
    try:
        expires_on = parse_dt(expires_on).date().isoformat()
    except Exception:
        fail(400, "invalid_date", "到货有效期格式不正确")
    batch_no = batch_no.strip()
    if not batch_no:
        fail(400, "batch_no_required", "批次号不能为空")
    with tx(conn):
        now_s = iso(now_utc())
        try:
            cur = conn.execute("INSERT INTO batches (flower_id, batch_no, expires_on, received_qty, available_qty, status, created_at) VALUES (?, ?, ?, ?, ?, 'ok', ?)", (flower_id, batch_no, expires_on, qty, qty, now_s))
        except sqlite3.IntegrityError:
            fail(409, "duplicate_batch", "批次号已存在")
        batch_id = cur.lastrowid
        conn.execute("INSERT INTO stock_ledger (batch_id, flower_id, delta, kind, reason, order_id, actor_id, created_at) VALUES (?, ?, ?, 'inbound', ?, NULL, ?, ?)", (batch_id, flower_id, qty, reason.strip(), user["id"], now_s))
        audit(conn, user, "inventory.inbound", "batch", batch_id, request_id, after={"batch_id": batch_id, "flower_id": flower_id, "qty": qty, "reason": reason.strip()})
    return {"batch_id": batch_id, "flower_id": flower_id, "batch_no": batch_no, "expires_on": expires_on, "available_qty": qty, "status": "ok"}

def waste(conn, user, batch_id, qty, reason, request_id):
    require_role(conn, user, ("florist",), "inventory.waste", "batch", batch_id, request_id)
    if qty <= 0:
        fail(400, "invalid_qty", "损耗数量必须大于 0")
    if not reason or not reason.strip():
        fail(400, "reason_required", "损耗需填写原因")
    with tx(conn):
        b = conn.execute("SELECT * FROM batches WHERE id = ?", (batch_id,)).fetchone()
        if not b:
            fail(404, "batch_not_found", "批次不存在")
        if b["available_qty"] < qty:
            fail(409, "insufficient_batch", "批次可用量不足")
        now_s = iso(now_utc())
        cur = conn.execute("UPDATE batches SET available_qty = available_qty - ? WHERE id = ? AND available_qty >= ?", (qty, batch_id, qty))
        if cur.rowcount != 1:
            fail(409, "insufficient_batch", "批次可用量不足")
        conn.execute("INSERT INTO stock_ledger (batch_id, flower_id, delta, kind, reason, order_id, actor_id, created_at) VALUES (?, ?, ?, 'waste', ?, NULL, ?, ?)", (batch_id, b["flower_id"], -qty, reason.strip(), user["id"], now_s))
        new_qty = b["available_qty"] - qty
        audit(conn, user, "inventory.waste", "batch", batch_id, request_id, before={"available_qty": b["available_qty"]}, after={"available_qty": new_qty, "qty": qty, "reason": reason.strip()})
    return {"batch_id": batch_id, "available_qty": new_qty}

def adjust(conn, user, batch_id, delta, reason, request_id):
    require_role(conn, user, ("florist",), "inventory.adjust", "batch", batch_id, request_id)
    if delta == 0:
        fail(400, "invalid_delta", "调整数量不能为 0")
    if not reason or not reason.strip():
        fail(400, "reason_required", "盘盈亏需填写原因")
    with tx(conn):
        b = conn.execute("SELECT * FROM batches WHERE id = ?", (batch_id,)).fetchone()
        if not b:
            fail(404, "batch_not_found", "批次不存在")
        new_qty = b["available_qty"] + delta
        if new_qty < 0:
            fail(409, "negative_stock", "调整后可用量不能为负")
        now_s = iso(now_utc())
        cur = conn.execute("UPDATE batches SET available_qty = available_qty + ? WHERE id = ? AND available_qty + ? >= 0", (delta, batch_id, delta))
        if cur.rowcount != 1:
            fail(409, "negative_stock", "调整后可用量不能为负")
        conn.execute("INSERT INTO stock_ledger (batch_id, flower_id, delta, kind, reason, order_id, actor_id, created_at) VALUES (?, ?, ?, 'adjustment', ?, NULL, ?, ?)", (batch_id, b["flower_id"], delta, reason.strip(), user["id"], now_s))
        audit(conn, user, "inventory.adjust", "batch", batch_id, request_id, before={"available_qty": b["available_qty"]}, after={"available_qty": new_qty, "delta": delta, "reason": reason.strip()})
    return {"batch_id": batch_id, "available_qty": new_qty}

def _active_subscription(conn, subscriber_id):
    return conn.execute("SELECT * FROM subscriptions WHERE subscriber_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1", (subscriber_id,)).fetchone()

def _latest_subscription(conn, subscriber_id):
    return conn.execute("SELECT * FROM subscriptions WHERE subscriber_id = ? ORDER BY id DESC LIMIT 1", (subscriber_id,)).fetchone()

def _week_range(from_week, to_week):
    if from_week not in WEEKS or to_week not in WEEKS:
        fail(400, "invalid_week", "周次不在题包范围内")
    i, j = WEEKS.index(from_week), WEEKS.index(to_week)
    if i > j:
        fail(400, "invalid_range", "起始周不能晚于结束周")
    return WEEKS[i:j + 1]

def create_hold(conn, user, from_week, to_week, kind, request_id):
    require_role(conn, user, ("subscriber",), "hold.create", "schedule", None, request_id)
    if kind not in ("pause", "skip"):
        fail(400, "invalid_kind", "kind 只能是 pause 或 skip")
    weeks = _week_range(from_week, to_week)
    now = business_now(conn)
    sub = _active_subscription(conn, user["id"])
    if not sub:
        fail(409, "no_active_subscription", "当前没有生效中的订阅")
    for w in weeks:
        if week_cutoff(w) <= now:
            fail(409, "cutoff_passed", "该周已截单，不能暂停或跳过", week=w)
        if w < sub["start_week"] or w > sub["end_week"]:
            fail(400, "week_outside_subscription", "目标周不在订阅周期内", week=w)
    with tx(conn):
        now_s = iso(now)
        changed = []
        for w in weeks:
            o = conn.execute("SELECT id, status FROM week_orders WHERE subscriber_id = ? AND week = ?", (user["id"], w)).fetchone()
            if o and o["status"] in ("prepared", "out_for_delivery", "delivered", "rejected", "rescheduled"):
                fail(409, "order_locked", "该周单已配料或已进入配送，不能暂停或跳过", week=w)
            if o and o["status"] == "scheduled":
                conn.execute("DELETE FROM week_orders WHERE id = ? AND status = 'scheduled'", (o["id"],))
                changed.append(o["id"])
            conn.execute("INSERT OR REPLACE INTO holds (subscriber_id, week, kind, created_at) VALUES (?, ?, ?, ?)", (user["id"], w, kind, now_s))
        audit(conn, user, "hold.create", "schedule", user["id"], request_id, after={"from_week": from_week, "to_week": to_week, "kind": kind, "cancelled_order_ids": changed})
    return {"from_week": from_week, "to_week": to_week, "kind": kind, "weeks": weeks, "cancelled_order_ids": changed}

def release_hold(conn, user, from_week, to_week, request_id):
    require_role(conn, user, ("subscriber",), "hold.release", "schedule", None, request_id)
    weeks = _week_range(from_week, to_week)
    now = business_now(conn)
    for w in weeks:
        if week_cutoff(w) <= now:
            fail(409, "cutoff_passed", "该周已截单，不能解除暂停或跳过", week=w)
    with tx(conn):
        for w in weeks:
            conn.execute("DELETE FROM holds WHERE subscriber_id = ? AND week = ?", (user["id"], w))
        audit(conn, user, "hold.release", "schedule", user["id"], request_id, after={"from_week": from_week, "to_week": to_week})
    return {"from_week": from_week, "to_week": to_week, "weeks": weeks}

def list_holds(conn, user):
    rows = conn.execute("SELECT subscriber_id, week, kind, created_at FROM holds WHERE subscriber_id = ? ORDER BY week", (user["id"],)).fetchall()
    return [dict(r) for r in rows]

def generate_week(conn, user, week, request_id):
    require_role(conn, user, ("dispatcher", "owner"), "schedule.generate", "week", None, request_id)
    if week not in WEEKS:
        fail(400, "invalid_week", "周次不在题包范围内")
    with tx(conn):
        now_dt = business_now(conn)
        now_s = iso(now_dt)
        cutoff = week_cutoff(week)
        before = {r["id"] for r in conn.execute("SELECT id FROM week_orders WHERE week = ?", (week,)).fetchall()}
        skipped_late = []
        subs = conn.execute("SELECT s.* FROM subscriptions s JOIN users u ON u.id = s.subscriber_id WHERE s.status = 'active' AND u.role = 'subscriber' AND s.start_week <= ? AND s.end_week >= ? ORDER BY s.id", (week, week)).fetchall()
        for sub in subs:
            held = conn.execute("SELECT 1 FROM holds WHERE subscriber_id = ? AND week = ?", (sub["subscriber_id"], week)).fetchone()
            exists = conn.execute("SELECT 1 FROM week_orders WHERE subscriber_id = ? AND week = ?", (sub["subscriber_id"], week)).fetchone()
            if held:
                continue
            if cutoff <= now_dt:
                if not exists:
                    skipped_late.append(sub["subscriber_id"])
                continue
            conn.execute("INSERT INTO week_orders (subscriber_id, subscription_id, plan_id, week, delivery_date, status, signature_code, created_at) SELECT ?, ?, ?, ?, ?, 'scheduled', ?, ? WHERE NOT EXISTS (SELECT 1 FROM week_orders WHERE subscriber_id = ? AND week = ?)", (sub["subscriber_id"], sub["id"], sub["plan_id"], week, week_delivery_date(week), "pending", now_s, sub["subscriber_id"], week))
        created = sorted(r["id"] for r in conn.execute("SELECT id FROM week_orders WHERE week = ?", (week,)).fetchall() if r["id"] not in before)
        for oid in created:
            conn.execute("UPDATE week_orders SET signature_code = ? WHERE id = ? AND signature_code = 'pending'", (signature_code_for(oid), oid))
        audit(conn, user, "schedule.generate", "week", None, request_id, after={"week": week, "created_order_ids": created, "revived_order_ids": [], "skipped_late": skipped_late})
        total = conn.execute("SELECT COUNT(*) AS c FROM week_orders WHERE week = ?", (week,)).fetchone()["c"]
    return {"week": week, "created_order_ids": created, "revived_order_ids": [], "skipped_late": skipped_late, "total_orders": total}

def create_subscription(conn, user, subscriber_id, plan_id, start_week, end_week, request_id):
    require_role(conn, user, ("owner",), "subscription.create", "subscription", None, request_id)
    target = conn.execute("SELECT * FROM users WHERE id = ?", (subscriber_id,)).fetchone()
    if not target or target["role"] != "subscriber":
        fail(404, "subscriber_not_found", "订户不存在")
    if not conn.execute("SELECT 1 FROM plans WHERE id = ?", (plan_id,)).fetchone():
        fail(404, "plan_not_found", "方案不存在")
    now_dt = business_now(conn)
    open_weeks = [w for w in WEEKS if week_cutoff(w) > now_dt]
    if not open_weeks:
        fail(409, "no_open_week", "当前没有未截单的周次")
    start_week = start_week or open_weeks[0]
    end_week = end_week or WEEKS[-1]
    if start_week not in WEEKS or end_week not in WEEKS or start_week > end_week:
        fail(400, "invalid_week_range", "周次范围不正确")
    if week_cutoff(start_week) <= now_dt:
        fail(400, "cutoff_passed", "新订阅必须从未截单的周次开始")
    if _active_subscription(conn, subscriber_id):
        fail(409, "active_subscription_exists", "该订户已有生效订阅")
    with tx(conn):
        now_s = iso(now_dt)
        cur = conn.execute("INSERT INTO subscriptions (subscriber_id, plan_id, start_week, end_week, status, created_at) VALUES (?, ?, ?, ?, 'active', ?)", (subscriber_id, plan_id, start_week, end_week, now_s))
        sid = cur.lastrowid
        audit(conn, user, "subscription.create", "subscription", sid, request_id, after={"subscriber_id": subscriber_id, "plan_id": plan_id, "start_week": start_week, "end_week": end_week})
    return {"id": sid, "subscriber_id": subscriber_id, "plan_id": plan_id, "start_week": start_week, "end_week": end_week, "status": "active"}

def _cancel_subscription(conn, user, reason, request_id):
    sub = _active_subscription(conn, user["id"])
    if not sub:
        fail(409, "no_active_subscription", "当前没有生效中的订阅")
    now_dt = business_now(conn)
    now_s = iso(now_dt)
    conn.execute("UPDATE subscriptions SET status = 'cancelled', cancelled_at = ?, cancel_reason = ? WHERE id = ?", (now_s, reason, sub["id"]))
    rows = conn.execute("SELECT id, week FROM week_orders WHERE subscriber_id = ? AND subscription_id = ? AND status IN ('scheduled', 'prepared')", (user["id"], sub["id"])).fetchall()
    cancelled = []
    for o in rows:
        if week_cutoff(o["week"]) > now_dt:
            conn.execute("UPDATE week_orders SET status = 'cancelled', status_reason = 'subscription cancelled' WHERE id = ?", (o["id"],))
            cancelled.append(o["id"])
    audit(conn, user, "subscription.cancel", "subscription", sub["id"], request_id, after={"subscription_id": sub["id"], "reason": reason, "cancelled_order_ids": cancelled})
    return {"subscription_id": sub["id"], "cancelled_order_ids": cancelled, "reason": reason}

def cancel_subscription(conn, user, confirm, reason, request_id):
    require_role(conn, user, ("subscriber",), "subscription.cancel", "subscription", None, request_id)
    if confirm is not True:
        fail(400, "confirmation_required", "退出必须由订户本人明确确认")
    with tx(conn):
        return _cancel_subscription(conn, user, (reason or "订户确认退出").strip()[:300], request_id)

def _card_dict(conn, row):
    d = dict(row)
    names = conn.execute("SELECT id, display_name FROM users WHERE id IN (?, ?)", (row["sender_id"], row["recipient_id"])).fetchall()
    name_map = {r["id"]: r["display_name"] for r in names}
    o = conn.execute("SELECT week FROM week_orders WHERE id = ?", (row["order_id"],)).fetchone()
    d["sender_name"] = name_map.get(row["sender_id"], "")
    d["recipient_name"] = name_map.get(row["recipient_id"], "")
    d["week"] = o["week"] if o else None
    return d

def _card_row(conn, card_id):
    row = conn.execute("SELECT * FROM gift_cards WHERE id = ?", (card_id,)).fetchone()
    if not row:
        fail(404, "gift_not_found", "赠礼卡不存在")
    return row

def _validate_card(design, message):
    if design not in GIFT_DESIGNS:
        fail(400, "invalid_design", "卡面必须从原创花谱中选择")
    if not isinstance(message, str) or not message.strip():
        fail(400, "message_required", "请填写站内留言")
    text = message.strip()
    if len(text) > 120:
        fail(400, "message_too_long", "留言不能超过 120 字")
    return text

def create_gift(conn, user, order_id, recipient_id, design, message, request_id):
    require_role(conn, user, ("subscriber",), "gift.create", "gift_card", None, request_id)
    text = _validate_card(design, message)
    recipient = conn.execute("SELECT * FROM users WHERE id = ?", (recipient_id,)).fetchone()
    if not recipient or recipient["role"] != "subscriber":
        fail(404, "recipient_not_found", "受赠订户不存在")
    order = conn.execute("SELECT * FROM week_orders WHERE id = ?", (order_id,)).fetchone()
    if not order:
        fail(404, "order_not_found", "周单不存在")
    if order["subscriber_id"] != user["id"]:
        deny(conn, user, "gift.create", "order", order_id, request_id)
    if order["status"] not in ("scheduled", "prepared"):
        fail(409, "order_not_eligible", "只能为未出发的周单寄送赠礼卡")
    with tx(conn):
        now_s = iso(now_utc())
        cur = conn.execute("INSERT INTO gift_cards (order_id, sender_id, recipient_id, design, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?)", (order_id, user["id"], recipient_id, design, text, now_s, now_s))
        card_id = cur.lastrowid
        audit(conn, user, "gift.create", "gift_card", card_id, request_id, after={"card_id": card_id, "order_id": order_id, "design": design, "recipient_id": recipient_id})
    return _card_dict(conn, _card_row(conn, card_id))

def list_gifts(conn, user, request_id):
    require_role(conn, user, ("subscriber",), "gift.read", "gift_card", None, request_id)
    rows = conn.execute("SELECT * FROM gift_cards WHERE sender_id = ? OR (recipient_id = ? AND status = 'sent') ORDER BY id DESC", (user["id"], user["id"])).fetchall()
    return [_card_dict(conn, r) for r in rows]

def get_gift(conn, user, card_id, request_id):
    row = _card_row(conn, card_id)
    visible = row["sender_id"] == user["id"] or (row["recipient_id"] == user["id"] and row["status"] == "sent")
    if not visible:
        deny(conn, user, "gift.read", "gift_card", card_id, request_id)
    return _card_dict(conn, row)

def revoke_gift(conn, user, card_id, request_id):
    row = _card_row(conn, card_id)
    if row["sender_id"] != user["id"]:
        deny(conn, user, "gift.revoke", "gift_card", card_id, request_id)
    if row["status"] != "sent":
        fail(409, "not_sent", "只有已发出的赠礼卡可以撤回")
    with tx(conn):
        now_s = iso(now_utc())
        conn.execute("UPDATE gift_cards SET status = 'revoked', updated_at = ? WHERE id = ? AND status = 'sent'", (now_s, card_id))
        audit(conn, user, "gift.revoke", "gift_card", card_id, request_id, before={"status": "sent"}, after={"status": "revoked"})
    return _card_dict(conn, _card_row(conn, card_id))

def resend_gift(conn, user, card_id, design, message, request_id):
    old = _card_row(conn, card_id)
    if old["sender_id"] != user["id"]:
        deny(conn, user, "gift.resend", "gift_card", card_id, request_id)
    if old["status"] != "revoked":
        fail(409, "not_revoked", "撤回后才能重发")
    design = design if design is not None else old["design"]
    message = message if message is not None else old["message"]
    text = _validate_card(design, message)
    order = conn.execute("SELECT * FROM week_orders WHERE id = ?", (old["order_id"],)).fetchone()
    if not order or order["status"] not in ("scheduled", "prepared"):
        fail(409, "order_not_eligible", "周单已出发，不能重发赠礼卡")
    with tx(conn):
        now_s = iso(now_utc())
        cur = conn.execute("INSERT INTO gift_cards (order_id, sender_id, recipient_id, design, message, status, created_at, updated_at, prev_card_id) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?, ?)", (old["order_id"], user["id"], old["recipient_id"], design, text, now_s, now_s, old["id"]))
        new_id = cur.lastrowid
        audit(conn, user, "gift.resend", "gift_card", new_id, request_id, after={"old_card_id": old["id"], "new_card_id": new_id, "design": design})
    return _card_dict(conn, _card_row(conn, new_id))

def _retention_view(conn, subscriber_row):
    sub = _latest_subscription(conn, subscriber_row["id"])
    plan = None
    if sub:
        plan = conn.execute("SELECT id, name, price_cents FROM plans WHERE id = ?", (sub["plan_id"],)).fetchone()
    return {
        "subscriber_id": subscriber_row["id"], "subscriber_name": subscriber_row["display_name"],
        "subscription_status": sub["status"] if sub else "none",
        "plan_id": plan["id"] if plan else None, "plan_name": plan["name"] if plan else None,
        "options": RETENTION_OPTIONS, "default_choice": None,
    }

def view_my_retention(conn, user, request_id):
    require_role(conn, user, ("subscriber",), "retention.view", "subscriber", user["id"], request_id)
    with tx(conn):
        audit(conn, user, "retention.view", "subscriber", user["id"], request_id, after={"view": "self"})
        return _retention_view(conn, user)

def view_retention_for(conn, user, subscriber_id, request_id):
    require_role(conn, user, ("support", "owner"), "retention.view", "subscriber", subscriber_id, request_id)
    row = conn.execute("SELECT * FROM users WHERE id = ?", (subscriber_id,)).fetchone()
    if not row or row["role"] != "subscriber":
        fail(404, "subscriber_not_found", "订户不存在")
    with tx(conn):
        audit(conn, user, "retention.view", "subscriber", subscriber_id, request_id, after={"view": "staff"})
        return _retention_view(conn, row)

def retention_contact(conn, user, subscriber_id, channel, note, request_id):
    require_role(conn, user, ("support",), "retention.contact", "subscriber", subscriber_id, request_id)
    row = conn.execute("SELECT * FROM users WHERE id = ?", (subscriber_id,)).fetchone()
    if not row or row["role"] != "subscriber":
        fail(404, "subscriber_not_found", "订户不存在")
    if channel not in ("phone", "wechat", "email"):
        fail(400, "invalid_channel", "沟通渠道只能是 phone、wechat 或 email")
    text = (note or "").strip()
    if not text or len(text) > 500:
        fail(400, "invalid_note", "沟通记录不能为空且不超过 500 字")
    with tx(conn):
        audit(conn, user, "retention.contact", "subscriber", subscriber_id, request_id, after={"channel": channel, "note": text})
    return {"subscriber_id": subscriber_id, "channel": channel, "recorded": True}

def retention_remind(conn, user, subscriber_id, note, request_id):
    require_role(conn, user, ("support",), "retention.remind", "subscriber", subscriber_id, request_id)
    row = conn.execute("SELECT * FROM users WHERE id = ?", (subscriber_id,)).fetchone()
    if not row or row["role"] != "subscriber":
        fail(404, "subscriber_not_found", "订户不存在")
    text = (note or "").strip()
    if not text or len(text) > 500:
        fail(400, "invalid_note", "提醒内容不能为空且不超过 500 字")
    with tx(conn):
        now_s = iso(now_utc())
        cur = conn.execute("INSERT INTO notifications (subscriber_id, actor_id, note, created_at) VALUES (?, ?, ?, ?)", (subscriber_id, user["id"], text, now_s))
        audit(conn, user, "retention.remind", "subscriber", subscriber_id, request_id, after={"notification_id": cur.lastrowid, "note": text})
    return {"notification_id": cur.lastrowid, "subscriber_id": subscriber_id}

def my_notifications(conn, user):
    rows = conn.execute("SELECT n.id, n.subscriber_id, n.actor_id, u.display_name AS actor_name, n.note, n.created_at FROM notifications n JOIN users u ON u.id = n.actor_id WHERE n.subscriber_id = ? ORDER BY n.id DESC", (user["id"],)).fetchall()
    return [dict(r) for r in rows]

def retention_choice(conn, user, choice, confirm, reason, request_id):
    require_role(conn, user, ("subscriber",), "retention.choice", "subscriber", user["id"], request_id)
    if choice not in [o["key"] for o in RETENTION_OPTIONS]:
        fail(400, "invalid_choice", "挽留选项不正确")
    if choice == "confirm_cancel" and confirm is not True:
        fail(400, "confirmation_required", "退出必须由订户本人明确确认")
    with tx(conn):
        audit(conn, user, "retention.choice", "subscriber", user["id"], request_id, after={"choice": choice})
        cancelled = None
        if choice == "confirm_cancel":
            cancelled = _cancel_subscription(conn, user, (reason or "订户在退出页明确确认").strip()[:300], request_id)
    return {"choice": choice, "logged": True, "cancellation": cancelled}

def _route_row(conn, route_id):
    row = conn.execute("SELECT * FROM routes WHERE id = ?", (route_id,)).fetchone()
    if not row:
        fail(404, "route_not_found", "路线不存在")
    return row

def _route_dict(conn, row):
    d = dict(row)
    drv = conn.execute("SELECT display_name FROM users WHERE id = ?", (row["driver_id"],)).fetchone()
    d["driver_name"] = drv["display_name"] if drv else ""
    stops = conn.execute("SELECT rs.order_id, rs.sequence, o.subscriber_id, u.display_name AS subscriber_name, o.week, o.status, o.delivery_date, o.status_reason FROM route_stops rs JOIN week_orders o ON o.id = rs.order_id JOIN users u ON u.id = o.subscriber_id WHERE rs.route_id = ? ORDER BY rs.sequence, rs.order_id", (row["id"],)).fetchall()
    d["stops"] = [dict(s) for s in stops]
    return d

def create_route(conn, user, week, driver_id, order_ids, request_id):
    require_role(conn, user, ("dispatcher",), "route.create", "route", None, request_id)
    if week not in WEEKS:
        fail(400, "invalid_week", "周次不在题包范围内")
    driver = conn.execute("SELECT * FROM users WHERE id = ?", (driver_id,)).fetchone()
    if not driver or driver["role"] != "driver":
        fail(404, "driver_not_found", "配送员不存在")
    if not order_ids:
        fail(400, "orders_required", "至少选择一个已配料周单")
    if len(set(order_ids)) != len(order_ids):
        fail(400, "duplicate_orders", "同一周单不能重复编排")
    with tx(conn):
        now_s = iso(now_utc())
        orders = []
        for oid in order_ids:
            o = conn.execute("SELECT * FROM week_orders WHERE id = ?", (oid,)).fetchone()
            if not o:
                fail(404, "order_not_found", "周单不存在", order_id=oid)
            if o["week"] != week:
                fail(400, "week_mismatch", "周单不属于指定周次", order_id=oid)
            if o["status"] != "prepared":
                fail(409, "order_not_ready", "只有已配料周单可以排线", order_id=oid)
            if conn.execute("SELECT 1 FROM route_stops WHERE order_id = ?", (oid,)).fetchone():
                fail(409, "already_routed", "周单已在其他路线中", order_id=oid)
            orders.append(oid)
        cur = conn.execute("INSERT INTO routes (week, driver_id, status, created_by, created_at) VALUES (?, ?, 'planned', ?, ?)", (week, driver_id, user["id"], now_s))
        route_id = cur.lastrowid
        for seq, oid in enumerate(orders, start=1):
            conn.execute("INSERT INTO route_stops (order_id, route_id, sequence) VALUES (?, ?, ?)", (oid, route_id, seq))
        audit(conn, user, "route.create", "route", route_id, request_id, after={"route_id": route_id, "week": week, "driver_id": driver_id, "order_ids": orders})
        return _route_dict(conn, _route_row(conn, route_id))

def list_routes(conn, user, week, request_id):
    require_role(conn, user, ("dispatcher", "owner"), "route.read", "route", None, request_id)
    if week:
        rows = conn.execute("SELECT * FROM routes WHERE week = ? ORDER BY id", (week,)).fetchall()
    else:
        rows = conn.execute("SELECT * FROM routes ORDER BY id").fetchall()
    return [_route_dict(conn, r) for r in rows]

def my_routes(conn, user, request_id):
    require_role(conn, user, ("driver",), "route.read", "route", None, request_id)
    rows = conn.execute("SELECT * FROM routes WHERE driver_id = ? ORDER BY id", (user["id"],)).fetchall()
    return [_route_dict(conn, r) for r in rows]

def get_route(conn, user, route_id, request_id):
    row = _route_row(conn, route_id)
    if user["role"] == "driver" and row["driver_id"] != user["id"]:
        deny(conn, user, "route.read", "route", route_id, request_id)
    if user["role"] not in ("dispatcher", "owner", "driver"):
        deny(conn, user, "route.read", "route", route_id, request_id)
    return _route_dict(conn, row)

def reorder_route(conn, user, route_id, order_ids, request_id):
    require_role(conn, user, ("dispatcher",), "route.reorder", "route", route_id, request_id)
    row = _route_row(conn, route_id)
    if row["status"] != "planned":
        fail(409, "route_departed", "路线已出发，不能调序")
    existing = [r["order_id"] for r in conn.execute("SELECT order_id FROM route_stops WHERE route_id = ? ORDER BY sequence", (route_id,)).fetchall()]
    if sorted(existing) != sorted(order_ids):
        fail(400, "stop_set_mismatch", "调序必须包含原路线的全部周单")
    with tx(conn):
        for seq, oid in enumerate(order_ids, start=1):
            conn.execute("UPDATE route_stops SET sequence = ? WHERE route_id = ? AND order_id = ?", (seq, route_id, oid))
        audit(conn, user, "route.reorder", "route", route_id, request_id, before={"order_ids": existing}, after={"order_ids": order_ids})
    return _route_dict(conn, _route_row(conn, route_id))

def depart_route(conn, user, route_id, request_id):
    row = _route_row(conn, route_id)
    if user["role"] != "driver" or row["driver_id"] != user["id"]:
        deny(conn, user, "route.depart", "route", route_id, request_id)
    with tx(conn):
        row = _route_row(conn, route_id)
        if row["status"] != "planned":
            fail(409, "route_departed", "路线已出发")
        stops = conn.execute("SELECT rs.order_id, o.status FROM route_stops rs JOIN week_orders o ON o.id = rs.order_id WHERE rs.route_id = ? ORDER BY rs.sequence", (route_id,)).fetchall()
        for s in stops:
            if s["status"] != "prepared":
                fail(409, "order_not_ready", "路线中仍有周单不在已配料状态", order_id=s["order_id"])
        now_s = iso(now_utc())
        for s in stops:
            cur = conn.execute("UPDATE week_orders SET status = 'out_for_delivery', status_reason = NULL, departed_at = ? WHERE id = ? AND status = 'prepared'", (now_s, s["order_id"]))
            if cur.rowcount != 1:
                fail(409, "order_not_ready", "路线中周单状态已变化", order_id=s["order_id"])
        conn.execute("UPDATE routes SET status = 'departed', departed_at = ? WHERE id = ? AND status = 'planned'", (now_s, route_id))
        audit(conn, user, "route.depart", "route", route_id, request_id, after={"route_id": route_id, "order_ids": [s["order_id"] for s in stops]})
    return _route_dict(conn, _route_row(conn, route_id))

def _complete_delivery(conn, user, order_row, method, request_id):
    now_s = iso(now_utc())
    try:
        conn.execute("INSERT INTO receipts (order_id, subscriber_id, received_name, received_at, method, mark) VALUES (?, ?, ?, ?, ?, ?)", (order_row["id"], order_row["subscriber_id"], order_row["subscriber_name"], now_s, method, "QINGLAN-DEMO-MARK"))
    except sqlite3.IntegrityError:
        fail(409, "already_signed", "该周单已签收，不能重复签收")
    cur = conn.execute("UPDATE week_orders SET status = 'delivered', status_reason = NULL, delivered_at = ? WHERE id = ? AND status = 'out_for_delivery'", (now_s, order_row["id"]))
    if cur.rowcount != 1:
        fail(409, "already_signed", "该周单已不在待签收状态")
    return now_s

def deliver_order(conn, user, order_id, code, request_id):
    row = _order_row(conn, order_id)
    if user["role"] != "driver" or not _driver_assigned(conn, user["id"], order_id):
        deny(conn, user, "order.deliver", "order", order_id, request_id)
    if row["status"] != "out_for_delivery":
        fail(409, "not_out_for_delivery", "周单尚未出发")
    stored = conn.execute("SELECT signature_code FROM week_orders WHERE id = ?", (order_id,)).fetchone()["signature_code"]
    if not isinstance(code, str) or not secrets.compare_digest(code.strip(), stored):
        audit(conn, user, "order.deliver", "order", order_id, request_id, outcome="denied", after={"reason": "signature_code_mismatch"})
        fail(403, "invalid_code", "签收码不正确")
    method = "code"
    with tx(conn):
        row = _order_row(conn, order_id)
        if row["status"] != "out_for_delivery":
            fail(409, "already_signed", "该周单已签收或状态已变化")
        _complete_delivery(conn, user, row, method, request_id)
        audit(conn, user, "order.deliver", "order", order_id, request_id, after={"order_id": order_id, "method": method})
    return _order_dict(conn, _order_row(conn, order_id))

def confirm_order(conn, user, order_id, confirmed, request_id):
    row = _order_row(conn, order_id)
    if user["role"] != "subscriber" or row["subscriber_id"] != user["id"]:
        deny(conn, user, "order.confirm", "order", order_id, request_id)
    if confirmed is not True:
        fail(400, "confirmation_required", "需要本人明确确认签收")
    if row["status"] != "out_for_delivery":
        fail(409, "not_out_for_delivery", "周单尚未出发")
    with tx(conn):
        row = _order_row(conn, order_id)
        if row["status"] != "out_for_delivery":
            fail(409, "already_signed", "该周单已签收或状态已变化")
        _complete_delivery(conn, user, row, "confirm", request_id)
        audit(conn, user, "order.confirm", "order", order_id, request_id, after={"order_id": order_id, "method": "confirm"})
    return _order_dict(conn, _order_row(conn, order_id))

def _driver_reason_action(conn, user, order_id, reason, new_status, action, request_id):
    row = _order_row(conn, order_id)
    if user["role"] != "driver" or not _driver_assigned(conn, user["id"], order_id):
        deny(conn, user, action, "order", order_id, request_id)
    if row["status"] != "out_for_delivery":
        fail(409, "not_out_for_delivery", "周单尚未出发")
    text = (reason or "").strip()
    if not text or len(text) > 300:
        fail(400, "reason_required", "必须填写原因且不超过 300 字")
    with tx(conn):
        cur = conn.execute("UPDATE week_orders SET status = ?, status_reason = ? WHERE id = ? AND status = 'out_for_delivery'", (new_status, text, order_id))
        if cur.rowcount != 1:
            fail(409, "not_out_for_delivery", "周单状态已变化")
        audit(conn, user, action, "order", order_id, request_id, before={"status": "out_for_delivery"}, after={"status": new_status, "reason": text})
    return _order_dict(conn, _order_row(conn, order_id))

def reject_order(conn, user, order_id, reason, request_id):
    return _driver_reason_action(conn, user, order_id, reason, "rejected", "order.reject", request_id)

def reschedule_order(conn, user, order_id, reason, request_id):
    return _driver_reason_action(conn, user, order_id, reason, "rescheduled", "order.reschedule", request_id)

def redeliver_order(conn, user, order_id, reason, request_id):
    require_role(conn, user, ("dispatcher",), "order.redeliver", "order", order_id, request_id)
    row = _order_row(conn, order_id)
    if row["status"] not in ("rejected", "rescheduled"):
        fail(409, "order_not_rejected", "只有拒收或改约的周单可以补送")
    text = (reason or "").strip()
    if not text or len(text) > 300:
        fail(400, "reason_required", "必须填写补送原因且不超过 300 字")
    with tx(conn):
        cur = conn.execute("UPDATE week_orders SET status = 'out_for_delivery', status_reason = ? WHERE id = ? AND status IN ('rejected', 'rescheduled')", (text, order_id))
        if cur.rowcount != 1:
            fail(409, "order_not_rejected", "周单状态已变化")
        audit(conn, user, "order.redeliver", "order", order_id, request_id, before={"status": row["status"]}, after={"status": "out_for_delivery", "reason": text})
    return _order_dict(conn, _order_row(conn, order_id))

def list_audit(conn, user, limit, action, outcome, request_id):
    require_role(conn, user, ("owner",), "audit.read", "audit", None, request_id)
    sql = "SELECT * FROM audit_log WHERE 1 = 1 "
    params = []
    if action:
        sql += "AND action = ? "
        params.append(action)
    if outcome:
        sql += "AND outcome = ? "
        params.append(outcome)
    sql += "ORDER BY id DESC LIMIT ?"
    params.append(max(1, min(int(limit or 200), 500)))
    rows = conn.execute(sql, params).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        d["before"] = json.loads(d.pop("before_json")) if d.get("before_json") else None
        d["after"] = json.loads(d.pop("after_json")) if d.get("after_json") else None
        result.append(d)
    return result
