import React, { useEffect, useState } from 'react';
import { api, clearToken, errText, getToken, setToken } from './api';

const ROLE_LABEL: Record<string, string> = {
  owner: '主理人', florist: '花艺师', support: '客服', dispatcher: '调度', driver: '配送员', subscriber: '订户',
};

function Login({ onLogin }: { onLogin: (user: any) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError('');
    try {
      const data = await api('/auth/login', { method: 'POST', body: { username, password } });
      setToken(data.token); onLogin(data.user);
    } catch (err) { setError(errText(err)); }
  }
  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit} aria-label="登录">
        <h1>青岚鲜花周配送台</h1>
        <p className="muted">当前为初始工作区：只含旧功能，新功能待完成</p>
        <label>账号<input data-testid="login-username" aria-label="账号" value={username} onChange={e => setUsername(e.target.value)} autoFocus /></label>
        <label>密码<input data-testid="login-password" aria-label="密码" type="password" value={password} onChange={e => setPassword(e.target.value)} /></label>
        {error && <div role="alert" data-testid="login-error" className="error">{error}</div>}
        <button data-testid="login-submit" type="submit">登录</button>
      </form>
    </div>
  );
}

function OrdersPage({ user }: { user: any }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [meta, setMeta] = useState<any>(null);
  const [week, setWeek] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<any>(null);
  async function load() {
    const q: string[] = [];
    if (week) q.push('week=' + encodeURIComponent(week));
    if (status) q.push('status=' + encodeURIComponent(status));
    try { setOrders(await api('/orders' + (q.length ? '?' + q.join('&') : ''))); } catch (err) { setError(errText(err)); }
  }
  useEffect(() => { load(); }, [week, status]);
  useEffect(() => { api('/meta').then(setMeta).catch(() => undefined); }, []);
  async function showDetail(id: number) {
    try { setDetail(await api('/orders/' + id)); } catch (err) { setError(errText(err)); }
  }
  return (
    <section className="card">
      <h2>{user.role === 'subscriber' ? '我的周历（只读）' : '周单列表（只读）'}</h2>
      <div className="row">
        <label>周次<select data-testid="orders-filter-week" value={week} onChange={e => setWeek(e.target.value)}><option value="">全部</option>{(meta ? meta.weeks : []).map((w: string) => <option key={w} value={w}>{w}</option>)}</select></label>
        <label>状态<select data-testid="orders-filter-status" value={status} onChange={e => setStatus(e.target.value)}><option value="">全部</option>{['scheduled','prepared','out_for_delivery','delivered','rejected','rescheduled','cancelled'].map(s => <option key={s} value={s}>{s}</option>)}</select></label>
        <button data-testid="orders-refresh" type="button" onClick={() => load()}>刷新</button>
      </div>
      {error && <div role="alert" className="error">{error}</div>}
      <table><thead><tr><th>单号</th><th>周次</th><th>订户</th><th>方案</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{orders.map(o => (
          <tr key={o.id} data-testid={'order-row-' + o.id}><td>{o.id}</td><td>{o.week}</td><td>{o.subscriber_name}</td><td>{o.plan_name}</td>
            <td data-testid={'order-status-' + o.id}>{o.status}</td>
            <td><button data-testid={'order-detail-' + o.id} type="button" onClick={() => showDetail(o.id)}>详情</button></td></tr>
        ))}</tbody></table>
      {detail && <div data-testid="order-detail" className="card"><h3>周单 {detail.id}</h3><p>周次 {detail.week} · 订户 {detail.subscriber_name} · 方案 {detail.plan_name}</p><p>状态 {detail.status} · 配送日 {detail.delivery_date}</p><p>方案金额（分）{detail.plan_price_cents}</p></div>}
    </section>
  );
}

function InventoryPage() {
  const [inv, setInv] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => { api('/inventory').then(setInv).catch(err => setError(errText(err))); }, []);
  return (
    <section className="card">
      <h2>花材库存（只读）</h2>
      {error && <div role="alert" className="error">{error}</div>}
      {inv && <p className="muted">业务日期 {inv.today}</p>}
      {inv && <table><thead><tr><th>批次</th><th>花材</th><th>有效期</th><th>可用</th><th>状态</th><th>可用判定</th></tr></thead>
        <tbody>{inv.batches.map((b: any) => <tr key={b.id} data-testid={'inventory-row-' + b.id}><td>{b.batch_no}</td><td>{b.flower_name}</td><td>{b.expires_on}</td><td>{b.available_qty}</td><td>{b.status}</td><td>{b.usable ? '可领用' : '禁领用'}</td></tr>)}</tbody></table>}
    </section>
  );
}

function AuditPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState('');
  useEffect(() => { api('/audit').then(setItems).catch(err => setError(errText(err))); }, []);
  return (
    <section className="card">
      <h2>基础审计查询</h2>
      {error && <div role="alert" className="error">{error}</div>}
      <table><thead><tr><th>编号</th><th>操作者</th><th>角色</th><th>动作</th><th>结果</th><th>时间</th></tr></thead>
        <tbody>{items.map(a => <tr key={a.id} data-testid={'audit-row-' + a.id}><td>{a.id}</td><td>{a.actor_id || '系统'}</td><td>{a.actor_role}</td><td>{a.action}</td><td>{a.outcome}</td><td>{a.created_at}</td></tr>)}</tbody></table>
    </section>
  );
}

const TABS: Record<string, { key: string; label: string }[]> = {
  subscriber: [{ key: 'orders', label: '我的周历' }],
  florist: [{ key: 'inventory', label: '花材库存' }],
  dispatcher: [{ key: 'orders', label: '周单列表' }],
  support: [{ key: 'orders', label: '周单列表' }],
  driver: [{ key: 'orders', label: '周单列表' }],
  owner: [{ key: 'orders', label: '周单列表' }, { key: 'inventory', label: '花材库存' }, { key: 'audit', label: '审计' }],
};

function App() {
  const [user, setUser] = useState<any>(null);
  const [tab, setTab] = useState('');
  const [checking, setChecking] = useState(true);
  useEffect(() => {
    if (!getToken()) { setChecking(false); return; }
    api('/auth/me').then(d => { setUser(d.user); setTab(TABS[d.user.role][0].key); }).catch(() => clearToken()).finally(() => setChecking(false));
  }, []);
  function onLogin(u: any) { setUser(u); setTab(TABS[u.role][0].key); }
  function logout() { api('/auth/logout', { method: 'POST' }).catch(() => undefined).finally(() => { clearToken(); setUser(null); setTab(''); }); }
  if (checking) return <div className="loading">加载中</div>;
  if (!user) return <Login onLogin={onLogin} />;
  const tabs = TABS[user.role] || [];
  return (
    <div className="app">
      <header><strong>青岚鲜花周配送台</strong><span data-testid="current-user">{user.display_name} · {ROLE_LABEL[user.role] || user.role}</span><button data-testid="logout-button" type="button" onClick={logout}>退出登录</button></header>
      <nav>{tabs.map(t => <button key={t.key} data-testid={'nav-' + t.key} className={tab === t.key ? 'active' : ''} type="button" onClick={() => setTab(t.key)}>{t.label}</button>)}</nav>
      <main>
        {tab === 'orders' && <OrdersPage user={user} />}
        {tab === 'inventory' && <InventoryPage />}
        {tab === 'audit' && <AuditPage />}
      </main>
    </div>
  );
}

export default App;
