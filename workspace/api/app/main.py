from contextlib import asynccontextmanager
from pathlib import Path
import secrets
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from . import db

@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    yield

app = FastAPI(title="Qinglan Flower Desk Legacy", version="0.9.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

def get_conn():
    conn = db.connect()
    try:
        yield conn
    finally:
        conn.close()

def current_user(conn=Depends(get_conn), x_qinglan_session: str | None = Header(default=None)):
    if not x_qinglan_session:
        raise HTTPException(status_code=401, detail={"code": "unauthorized", "message": "请先登录"})
    row = conn.execute("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?", (x_qinglan_session,)).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail={"code": "unauthorized", "message": "请先登录"})
    return dict(row)

def public_user(row):
    return {"id": row["id"], "username": row["username"], "display_name": row["display_name"], "role": row["role"]}

class LoginIn(BaseModel):
    username: str
    password: str

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "qinglan"}

@app.post("/api/auth/login")
def auth_login(body: LoginIn, conn=Depends(get_conn)):
    row = conn.execute("SELECT * FROM users WHERE username = ?", (body.username,)).fetchone()
    if not row or row["password_hash"] != db.hash_password(body.password):
        raise HTTPException(status_code=401, detail={"code": "invalid_credentials", "message": "用户名或密码不正确"})
    token = secrets.token_urlsafe(24)
    conn.execute("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)", (token, row["id"], db.iso(db.now_utc())))
    return {"token": token, "user": public_user(row)}

@app.post("/api/auth/logout")
def auth_logout(conn=Depends(get_conn), x_qinglan_session: str | None = Header(default=None), user=Depends(current_user)):
    conn.execute("DELETE FROM sessions WHERE token = ?", (x_qinglan_session,))
    return {"ok": True}

@app.get("/api/auth/me")
def auth_me(user=Depends(current_user)):
    return {"user": public_user(user)}

@app.get("/api/meta")
def get_meta(conn=Depends(get_conn), user=Depends(current_user)):
    return {"weeks": list(db.WEEKS), "business_now": db.iso(db.business_now(conn)), "cutoffs": {w: db.iso(db.week_cutoff(w)) for w in db.WEEKS}}

@app.get("/api/plans")
def get_plans(conn=Depends(get_conn), user=Depends(current_user)):
    return [dict(r) for r in conn.execute("SELECT id, name, price_cents, description FROM plans ORDER BY id").fetchall()]

ORDER_SQL = "SELECT o.id, o.subscriber_id, o.plan_id, o.week, o.delivery_date, o.status, o.status_reason, u.display_name AS subscriber_name, p.name AS plan_name, p.price_cents AS plan_price_cents FROM week_orders o JOIN users u ON u.id = o.subscriber_id JOIN plans p ON p.id = o.plan_id "

@app.get("/api/orders")
def get_orders(week: str | None = None, status: str | None = None, conn=Depends(get_conn), user=Depends(current_user)):
    sql = ORDER_SQL + "WHERE 1 = 1 "
    params = []
    if user["role"] == "subscriber":
        sql += "AND o.subscriber_id = ? "
        params.append(user["id"])
    if week:
        sql += "AND o.week = ? "
        params.append(week)
    if status:
        sql += "AND o.status = ? "
        params.append(status)
    sql += "ORDER BY o.week, o.subscriber_id, o.id"
    return [dict(r) for r in conn.execute(sql, params).fetchall()]

@app.get("/api/orders/{order_id}")
def get_order(order_id: int, conn=Depends(get_conn), user=Depends(current_user)):
    row = conn.execute(ORDER_SQL + "WHERE o.id = ?", (order_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail={"code": "order_not_found", "message": "周单不存在"})
    if user["role"] == "subscriber" and row["subscriber_id"] != user["id"]:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "只能查看自己的周单"})
    return dict(row)

@app.get("/api/inventory")
def get_inventory(conn=Depends(get_conn), user=Depends(current_user)):
    if user["role"] not in ("florist", "owner"):
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "当前角色无权查看库存"})
    today = db.business_now(conn).date().isoformat()
    rows = conn.execute("SELECT b.id, b.flower_id, f.name AS flower_name, f.unit, b.batch_no, b.expires_on, b.received_qty, b.available_qty, b.status, b.created_at FROM batches b JOIN flowers f ON f.id = b.flower_id ORDER BY b.flower_id, b.expires_on, b.id").fetchall()
    batches = []
    for row in rows:
        item = dict(row)
        item["usable"] = item["status"] == "ok" and item["expires_on"] >= today
        batches.append(item)
    flowers = []
    for f in conn.execute("SELECT id, name, unit FROM flowers ORDER BY id").fetchall():
        usable = [b for b in batches if b["flower_id"] == f["id"] and b["usable"]]
        flowers.append({"id": f["id"], "name": f["name"], "unit": f["unit"], "available": sum(b["available_qty"] for b in usable), "batch_count": len(usable)})
    return {"today": today, "flowers": flowers, "batches": batches}

@app.get("/api/audit")
def get_audit(conn=Depends(get_conn), user=Depends(current_user)):
    if user["role"] != "owner":
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "仅主理人可查看审计"})
    rows = conn.execute("SELECT id, actor_id, actor_role, action, object_type, object_id, outcome, request_id, created_at FROM audit_log ORDER BY id DESC LIMIT 200").fetchall()
    return [dict(r) for r in rows]

web_dist = Path(__file__).resolve().parents[2] / "web" / "dist"
if web_dist.is_dir():
    app.mount("/", StaticFiles(directory=str(web_dist), html=True), name="web")
