import hashlib, os, sqlite3, datetime
from contextlib import contextmanager
from pathlib import Path

WEEKS = [f"2027-W{i:02d}" for i in range(1, 10)]
DEFAULT_NOW = "2026-12-28T09:00:00+00:00"
DESIGNS = ["晨露", "晚霞", "山茶", "星愿"]
ROLES = ["owner", "florist", "support", "dispatcher", "driver", "subscriber"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, display_name TEXT NOT NULL, role TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plans (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price_cents INTEGER NOT NULL, description TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plan_items (plan_id INTEGER NOT NULL, flower_id INTEGER NOT NULL, qty INTEGER NOT NULL, PRIMARY KEY (plan_id, flower_id));
CREATE TABLE IF NOT EXISTS flowers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, unit TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS batches (id INTEGER PRIMARY KEY, flower_id INTEGER NOT NULL, batch_no TEXT NOT NULL UNIQUE, expires_on TEXT NOT NULL, received_qty INTEGER NOT NULL, available_qty INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('ok','blocked')), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS stock_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, batch_id INTEGER, flower_id INTEGER, delta INTEGER NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL, order_id INTEGER, actor_id INTEGER, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, subscriber_id INTEGER NOT NULL, plan_id INTEGER NOT NULL, start_week TEXT NOT NULL, end_week TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL, cancelled_at TEXT, cancel_reason TEXT);
CREATE TABLE IF NOT EXISTS week_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, subscriber_id INTEGER NOT NULL, subscription_id INTEGER NOT NULL, plan_id INTEGER NOT NULL, week TEXT NOT NULL, delivery_date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'scheduled', status_reason TEXT, signature_code TEXT NOT NULL, created_at TEXT NOT NULL, prepared_at TEXT, departed_at TEXT, delivered_at TEXT, UNIQUE (subscriber_id, week));
CREATE TABLE IF NOT EXISTS holds (subscriber_id INTEGER NOT NULL, week TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (subscriber_id, week));
CREATE TABLE IF NOT EXISTS pick_tasks (order_id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS routes (id INTEGER PRIMARY KEY AUTOINCREMENT, week TEXT NOT NULL, driver_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'planned', created_by INTEGER NOT NULL, created_at TEXT NOT NULL, departed_at TEXT);
CREATE TABLE IF NOT EXISTS route_stops (order_id INTEGER PRIMARY KEY, route_id INTEGER NOT NULL, sequence INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS receipts (order_id INTEGER PRIMARY KEY, subscriber_id INTEGER NOT NULL, received_name TEXT NOT NULL, received_at TEXT NOT NULL, method TEXT NOT NULL, mark TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS gift_cards (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER NOT NULL, sender_id INTEGER NOT NULL, recipient_id INTEGER NOT NULL, design TEXT NOT NULL, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'sent', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, prev_card_id INTEGER);
CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER, actor_role TEXT, action TEXT NOT NULL, object_type TEXT, object_id INTEGER, before_json TEXT, after_json TEXT, outcome TEXT NOT NULL, request_id TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, subscriber_id INTEGER NOT NULL, actor_id INTEGER NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_orders_sub_week ON week_orders (subscriber_id, week);
CREATE INDEX IF NOT EXISTS idx_ledger_batch ON stock_ledger (batch_id);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log (action);
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_append_only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_append_only'); END;
"""

def hash_password(password: str) -> str:
    return hashlib.sha256(("qinglan::" + password).encode("utf-8")).hexdigest()

def data_dir() -> Path:
    d = Path(os.environ.get("QINGLAN_DATA", Path(__file__).resolve().parent.parent / "data"))
    d.mkdir(parents=True, exist_ok=True)
    return d

def db_path() -> str:
    return os.environ.get("QINGLAN_DB") or str(data_dir() / "qinglan.db")

def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(db_path(), timeout=30, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn

@contextmanager
def tx(conn: sqlite3.Connection):
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")

def now_utc() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)

def iso(dt: datetime.datetime) -> str:
    return dt.astimezone(datetime.timezone.utc).isoformat(timespec="seconds")

def parse_dt(value: str) -> datetime.datetime:
    text = value.strip().replace("Z", "+00:00")
    dt = datetime.datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc)

def week_monday(week: str) -> datetime.date:
    year, num = week.split("-W")
    return datetime.date.fromisocalendar(int(year), int(num), 1)

def week_cutoff(week: str) -> datetime.datetime:
    monday = datetime.datetime.combine(week_monday(week), datetime.time(), tzinfo=datetime.timezone.utc)
    return monday - datetime.timedelta(days=3, hours=6)

def week_delivery_date(week: str) -> str:
    return (week_monday(week) + datetime.timedelta(days=5)).isoformat()

def signature_code_for(order_id: int) -> str:
    return str(100000 + (order_id * 7919 + 13) % 900000)

def get_setting(conn: sqlite3.Connection, key: str, default: str | None = None):
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else default

def business_now(conn: sqlite3.Connection) -> datetime.datetime:
    return parse_dt(get_setting(conn, "business_now", DEFAULT_NOW))

def init_db() -> None:
    conn = connect()
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA)
        seeded = get_setting(conn, "seeded")
        if seeded != "1":
            with tx(conn):
                seed(conn)
                conn.execute("INSERT OR REPLACE INTO settings (key, value) VALUES ('seeded', '1')")
    finally:
        conn.close()

def seed(conn: sqlite3.Connection) -> None:
    base = iso(parse_dt(DEFAULT_NOW))
    users = [
        (1, "owner", "林栀", "owner"), (2, "florist1", "苏棠", "florist"), (3, "florist2", "顾禾", "florist"),
        (4, "support", "温言", "support"), (5, "dispatcher", "宋乔", "dispatcher"), (6, "driver1", "陈骁", "driver"),
        (7, "driver2", "许舟", "driver"), (8, "sub1", "沈星", "subscriber"), (9, "sub2", "陆昭", "subscriber"),
        (10, "sub3", "白露", "subscriber"), (11, "sub4", "江澄", "subscriber"), (12, "sub5", "叶舒", "subscriber"),
        (13, "sub6", "阮宁", "subscriber"),
    ]
    for uid, uname, dname, role in users:
        conn.execute("INSERT INTO users (id, username, password_hash, display_name, role) VALUES (?, ?, ?, ?, ?)", (uid, uname, hash_password("qinglan-demo"), dname, role))
    conn.execute("INSERT INTO settings (key, value) VALUES ('business_now', ?)", (base,))
    plans = [
        (1, "晨光小束", 6800, "每周一束轻盈时令花，适合小空间桌面。"),
        (2, "午后花园", 9800, "玫瑰、绣球与尤加利的柔和组合。"),
        (3, "四季丰盈", 12800, "郁金香、向日葵与康乃馨的丰盈花束。"),
        (4, "主理人选定", 16800, "每周由主理人搭配的丰盛花束与花材。"),
    ]
    for row in plans:
        conn.execute("INSERT INTO plans (id, name, price_cents, description) VALUES (?, ?, ?, ?)", row)
    flowers = [(1, "玫瑰", "枝"), (2, "洋桔梗", "枝"), (3, "绣球", "枝"), (4, "郁金香", "枝"), (5, "尤加利", "枝"), (6, "满天星", "扎"), (7, "向日葵", "枝"), (8, "多头康乃馨", "枝"), (9, "小雏菊", "枝"), (10, "腊梅", "枝")]
    for row in flowers:
        conn.execute("INSERT INTO flowers (id, name, unit) VALUES (?, ?, ?)", row)
    recipes = {
        1: [(1, 3), (2, 2), (6, 1)], 2: [(1, 2), (3, 1), (5, 2), (9, 2)],
        3: [(4, 3), (7, 1), (8, 3), (5, 2), (10, 1)], 4: [(1, 4), (3, 1), (4, 2), (5, 3), (6, 2), (10, 1)],
    }
    for pid, items in recipes.items():
        for fid, qty in items:
            conn.execute("INSERT INTO plan_items (plan_id, flower_id, qty) VALUES (?, ?, ?)", (pid, fid, qty))
    batches = [
        (1, 1, "R-2701", "2027-01-08", 200, 200, "ok"), (2, 1, "R-2702", "2027-02-05", 120, 120, "ok"),
        (3, 2, "E-2701", "2027-01-12", 80, 80, "ok"), (4, 3, "H-2701", "2027-01-06", 40, 40, "ok"),
        (5, 4, "T-2701", "2027-01-10", 90, 90, "ok"), (6, 5, "U-2701", "2027-02-01", 150, 150, "ok"),
        (7, 6, "S-2701", "2027-01-20", 30, 30, "ok"), (8, 7, "N-2701", "2027-01-15", 25, 25, "ok"),
        (9, 8, "C-2701", "2027-01-18", 60, 60, "ok"), (10, 9, "D-2701", "2027-01-25", 50, 50, "ok"),
        (11, 10, "W-2700", "2026-12-20", 40, 40, "ok"), (12, 1, "R-2703", "2027-03-01", 60, 60, "blocked"),
        (13, 10, "W-2701", "2027-02-10", 25, 25, "ok"),
    ]
    for bid, fid, bno, exp, rec, avail, st in batches:
        conn.execute("INSERT INTO batches (id, flower_id, batch_no, expires_on, received_qty, available_qty, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (bid, fid, bno, exp, rec, avail, st, base))
    for bid, fid, bno, exp, rec, avail, st in batches:
        conn.execute("INSERT INTO stock_ledger (batch_id, flower_id, delta, kind, reason, order_id, actor_id, created_at) VALUES (?, ?, ?, 'inbound', '开题初始到货', NULL, ?, ?)", (bid, fid, rec, 2, base))
    subs = [(1, 8, 1), (2, 9, 2), (3, 10, 3), (4, 11, 4), (5, 12, 1), (6, 13, 2)]
    for sid, uid, pid in subs:
        conn.execute("INSERT INTO subscriptions (id, subscriber_id, plan_id, start_week, end_week, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)", (sid, uid, pid, WEEKS[0], WEEKS[-1], base))
    oid = 0
    for sid, uid, pid in subs:
        for week in WEEKS:
            oid += 1
            conn.execute("INSERT INTO week_orders (id, subscriber_id, subscription_id, plan_id, week, delivery_date, status, signature_code, created_at) VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)", (oid, uid, sid, pid, week, week_delivery_date(week), signature_code_for(oid), base))
    conn.execute("INSERT INTO audit_log (actor_id, actor_role, action, object_type, object_id, before_json, after_json, outcome, request_id, created_at) VALUES (NULL, 'system', 'seed', 'package', NULL, NULL, ?, 'allowed', 'seed-001', ?)", ('{"orders":54,"subscribers":6,"batches":13}', base))
