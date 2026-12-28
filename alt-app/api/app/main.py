from contextlib import asynccontextmanager
from pathlib import Path
import uuid
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from . import db, service

@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init_db()
    yield

app = FastAPI(title="Qinglan Flower Weekly Desk", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

def get_conn():
    conn = db.connect()
    try:
        yield conn
    finally:
        conn.close()

def current_user(conn=Depends(get_conn), x_qinglan_session: str | None = Header(default=None)):
    user = service.user_by_token(conn, x_qinglan_session)
    if not user:
        raise HTTPException(status_code=401, detail={"code": "unauthorized", "message": "请先登录"})
    return user

def request_id(x_request_id: str | None = Header(default=None)):
    return x_request_id or uuid.uuid4().hex[:16]

class LoginIn(BaseModel):
    username: str
    password: str

class ClockIn(BaseModel):
    now: str

class GenerateIn(BaseModel):
    week: str

class HoldIn(BaseModel):
    from_week: str
    to_week: str
    kind: str

class InboundIn(BaseModel):
    flower_id: int
    batch_no: str
    expires_on: str
    qty: int
    reason: str

class WasteIn(BaseModel):
    batch_id: int
    qty: int
    reason: str

class AdjustIn(BaseModel):
    batch_id: int
    delta: int
    reason: str

class RouteIn(BaseModel):
    week: str
    driver_id: int
    order_ids: list[int]

class ReorderIn(BaseModel):
    order_ids: list[int]

class DeliverIn(BaseModel):
    code: str

class ConfirmIn(BaseModel):
    confirmed: bool

class ReasonIn(BaseModel):
    reason: str

class GiftIn(BaseModel):
    order_id: int
    recipient_id: int
    design: str
    message: str

class ResendIn(BaseModel):
    design: str | None = None
    message: str | None = None

class ContactIn(BaseModel):
    channel: str
    note: str

class RemindIn(BaseModel):
    note: str

class ChooseIn(BaseModel):
    choice: str
    confirm: bool = False
    reason: str | None = None

class CancelIn(BaseModel):
    confirm: bool = False
    reason: str | None = None

class SubscriptionIn(BaseModel):
    subscriber_id: int
    plan_id: int
    start_week: str | None = None
    end_week: str | None = None

@app.get("/api/health")
def health():
    return {"status": "ok", "service": "qinglan"}

@app.post("/api/auth/login")
def auth_login(body: LoginIn, conn=Depends(get_conn)):
    return service.login(conn, body.username, body.password)

@app.post("/api/auth/logout")
def auth_logout(conn=Depends(get_conn), x_qinglan_session: str | None = Header(default=None), user=Depends(current_user)):
    return service.logout(conn, x_qinglan_session)

@app.get("/api/auth/me")
def auth_me(user=Depends(current_user)):
    return {"user": service.public_user(user)}

@app.get("/api/meta")
def get_meta(conn=Depends(get_conn), user=Depends(current_user)):
    return service.meta(conn)

@app.get("/api/plans")
def get_plans(conn=Depends(get_conn), user=Depends(current_user)):
    return service.list_plans(conn)

@app.get("/api/users")
def get_users(role: str | None = None, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.list_users(conn, user, role, rid)

@app.post("/api/admin/clock")
def post_clock(body: ClockIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.set_clock(conn, user, body.now, rid)

@app.get("/api/orders")
def get_orders(week: str | None = None, status: str | None = None, conn=Depends(get_conn), user=Depends(current_user)):
    return service.list_orders(conn, user, week, status)

@app.get("/api/orders/{order_id}")
def get_order(order_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.get_order(conn, user, order_id, rid)

@app.get("/api/orders/{order_id}/signature-code")
def order_signature_code(order_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.signature_code(conn, user, order_id, rid)

@app.post("/api/orders/{order_id}/pick")
def order_pick(order_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.pick_order(conn, user, order_id, rid)

@app.post("/api/orders/{order_id}/confirm")
def order_confirm(order_id: int, body: ConfirmIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.confirm_order(conn, user, order_id, body.confirmed, rid)

@app.post("/api/orders/{order_id}/deliver")
def order_deliver(order_id: int, body: DeliverIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.deliver_order(conn, user, order_id, body.code, rid)

@app.post("/api/orders/{order_id}/reject")
def order_reject(order_id: int, body: ReasonIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.reject_order(conn, user, order_id, body.reason, rid)

@app.post("/api/orders/{order_id}/reschedule")
def order_reschedule(order_id: int, body: ReasonIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.reschedule_order(conn, user, order_id, body.reason, rid)

@app.post("/api/orders/{order_id}/redeliver")
def order_redeliver(order_id: int, body: ReasonIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.redeliver_order(conn, user, order_id, body.reason, rid)

@app.post("/api/schedules/generate")
def schedules_generate(body: GenerateIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.generate_week(conn, user, body.week, rid)

@app.get("/api/holds")
def get_holds(conn=Depends(get_conn), user=Depends(current_user)):
    return service.list_holds(conn, user)

@app.post("/api/holds")
def post_hold(body: HoldIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.create_hold(conn, user, body.from_week, body.to_week, body.kind, rid)

@app.delete("/api/holds")
def delete_hold(from_week: str = Query(...), to_week: str = Query(...), conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.release_hold(conn, user, from_week, to_week, rid)

@app.get("/api/inventory")
def get_inventory(conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.list_inventory(conn, user, rid)

@app.get("/api/inventory/ledger")
def get_inventory_ledger(conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.inventory_ledger(conn, user, rid)

@app.post("/api/inventory/inbound")
def post_inbound(body: InboundIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.inbound(conn, user, body.flower_id, body.batch_no, body.expires_on, body.qty, body.reason, rid)

@app.post("/api/inventory/waste")
def post_waste(body: WasteIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.waste(conn, user, body.batch_id, body.qty, body.reason, rid)

@app.post("/api/inventory/adjust")
def post_adjust(body: AdjustIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.adjust(conn, user, body.batch_id, body.delta, body.reason, rid)

@app.get("/api/routes")
def get_routes(week: str | None = None, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.list_routes(conn, user, week, rid)

@app.get("/api/routes/mine")
def get_my_routes(conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.my_routes(conn, user, rid)

@app.post("/api/routes")
def post_route(body: RouteIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.create_route(conn, user, body.week, body.driver_id, body.order_ids, rid)

@app.get("/api/routes/{route_id}")
def get_route(route_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.get_route(conn, user, route_id, rid)

@app.patch("/api/routes/{route_id}/order")
def patch_route_order(route_id: int, body: ReorderIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.reorder_route(conn, user, route_id, body.order_ids, rid)

@app.post("/api/routes/{route_id}/depart")
def route_depart(route_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.depart_route(conn, user, route_id, rid)

@app.get("/api/gift-cards/designs")
def gift_designs(user=Depends(current_user)):
    return {"designs": service.GIFT_DESIGNS}

@app.get("/api/gift-cards")
def get_gifts(conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.list_gifts(conn, user, rid)

@app.post("/api/gift-cards")
def post_gift(body: GiftIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.create_gift(conn, user, body.order_id, body.recipient_id, body.design, body.message, rid)

@app.get("/api/gift-cards/{card_id}")
def get_gift(card_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.get_gift(conn, user, card_id, rid)

@app.post("/api/gift-cards/{card_id}/revoke")
def gift_revoke(card_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.revoke_gift(conn, user, card_id, rid)

@app.post("/api/gift-cards/{card_id}/resend")
def gift_resend(card_id: int, body: ResendIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.resend_gift(conn, user, card_id, body.design, body.message, rid)

@app.get("/api/retention/me")
def get_my_retention(conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.view_my_retention(conn, user, rid)

@app.post("/api/retention/choose")
def post_retention_choice(body: ChooseIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.retention_choice(conn, user, body.choice, body.confirm, body.reason, rid)

@app.get("/api/retention/{subscriber_id}")
def get_retention(subscriber_id: int, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.view_retention_for(conn, user, subscriber_id, rid)

@app.post("/api/retention/{subscriber_id}/contact")
def post_retention_contact(subscriber_id: int, body: ContactIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.retention_contact(conn, user, subscriber_id, body.channel, body.note, rid)

@app.post("/api/retention/{subscriber_id}/remind")
def post_retention_remind(subscriber_id: int, body: RemindIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.retention_remind(conn, user, subscriber_id, body.note, rid)

@app.get("/api/notifications/me")
def get_my_notifications(conn=Depends(get_conn), user=Depends(current_user)):
    return service.my_notifications(conn, user)

@app.post("/api/subscriptions")
def post_subscription(body: SubscriptionIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.create_subscription(conn, user, body.subscriber_id, body.plan_id, body.start_week, body.end_week, rid)

@app.post("/api/subscriptions/cancel")
def post_cancel(body: CancelIn, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.cancel_subscription(conn, user, body.confirm, body.reason, rid)

@app.get("/api/audit")
def get_audit(limit: int = 200, action: str | None = None, outcome: str | None = None, conn=Depends(get_conn), user=Depends(current_user), rid=Depends(request_id)):
    return service.list_audit(conn, user, limit, action, outcome, rid)

web_dist = Path(__file__).resolve().parents[2] / "web" / "dist"
if web_dist.is_dir():
    app.mount("/", StaticFiles(directory=str(web_dist), html=True), name="web")
