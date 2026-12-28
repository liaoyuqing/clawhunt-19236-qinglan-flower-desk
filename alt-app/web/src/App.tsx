import React, { useEffect, useState } from 'react';
import { api, clearToken, errText, getToken, setToken } from './api';

const ROLE_LABEL: Record<string, string> = {
  owner: '主理人', florist: '花艺师', support: '客服', dispatcher: '调度', driver: '配送员', subscriber: '订户',
};

function Login({ onLogin }: { onLogin: (user: any) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const data = await api('/auth/login', { method: 'POST', body: { username, password } });
      setToken(data.token);
      onLogin(data.user);
    } catch (err: any) {
      setError(errText(err));
    } finally { setBusy(false); }
  }
  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit} aria-label="登录">
        <h1>青岚鲜花周配送台</h1>
        <p className="muted">虚构花艺工作室的每周订阅配送工作台</p>
        <label>账号<input data-testid="login-username" aria-label="账号" value={username} onChange={e => setUsername(e.target.value)} autoFocus /></label>
        <label>密码<input data-testid="login-password" aria-label="密码" type="password" value={password} onChange={e => setPassword(e.target.value)} /></label>
        {error && <div role="alert" data-testid="login-error" className="error">{error}</div>}
        <button data-testid="login-submit" type="submit" disabled={busy}>{busy ? '登录中' : '登录'}</button>
      </form>
    </div>
  );
}

function OrdersPage({ user }: { user: any }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [meta, setMeta] = useState<any>(null);
  const [week, setWeek] = useState('');
  const [status, setStatus] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [pickError, setPickError] = useState('');
  const [pickOk, setPickOk] = useState('');
  const [codes, setCodes] = useState<Record<number, string>>({});
  const [genWeek, setGenWeek] = useState('');
  const [genMsg, setGenMsg] = useState('');

  async function load(w?: string, st?: string) {
    const q: string[] = [];
    const useWeek = w !== undefined ? w : week;
    const useStatus = st !== undefined ? st : status;
    if (useWeek) q.push('week=' + encodeURIComponent(useWeek));
    if (useStatus) q.push('status=' + encodeURIComponent(useStatus));
    try { setOrders(await api('/orders' + (q.length ? '?' + q.join('&') : ''))); } catch (err) { setError(errText(err)); }
  }
  useEffect(() => { load(); }, [week, status]);
  useEffect(() => { api('/meta').then(m => { setMeta(m); setGenWeek(m.weeks[1]); }).catch(() => undefined); }, []);

  async function pick(id: number) {
    setPickError(''); setPickOk('');
    try {
      const res = await api('/orders/' + id + '/pick', { method: 'POST' });
      setPickOk('周单 ' + id + ' 已配料，共 ' + res.picked.length + ' 种花材');
      await load();
    } catch (err) { setPickError(errText(err)); }
  }
  async function showCode(id: number) {
    try { const res = await api('/orders/' + id + '/signature-code'); setCodes({ ...codes, [id]: res.code }); } catch (err) { setError(errText(err)); }
  }
  async function confirm(id: number) {
    try { await api('/orders/' + id + '/confirm', { method: 'POST', body: { confirmed: true } }); setMessage('周单 ' + id + ' 已确认签收'); await load(); } catch (err) { setError(errText(err)); }
  }
  async function generate() {
    setGenMsg('');
    try {
      const res = await api('/schedules/generate', { method: 'POST', body: { week: genWeek } });
      setGenMsg('生成完成：新建 ' + res.created_order_ids.length + '，恢复 ' + res.revived_order_ids.length + '，该周共 ' + res.total_orders + ' 单');
      await load();
    } catch (err) { setGenMsg(errText(err)); }
  }

  return (
    <section className="card">
      <h2>{user.role === 'florist' ? '周单配料' : user.role === 'dispatcher' ? '周单与排期' : user.role === 'subscriber' ? '我的周历' : '周单总览'}</h2>
      <div className="row">
        <label>周次<select data-testid="orders-filter-week" value={week} onChange={e => setWeek(e.target.value)}><option value="">全部</option>{(meta ? meta.weeks : []).map((w: string) => <option key={w} value={w}>{w}</option>)}</select></label>
        <label>状态<select data-testid="orders-filter-status" value={status} onChange={e => setStatus(e.target.value)}><option value="">全部</option>{['scheduled','prepared','out_for_delivery','delivered','rejected','rescheduled','cancelled'].map(s => <option key={s} value={s}>{s}</option>)}</select></label>
        <button data-testid="orders-refresh" onClick={() => load()} type="button">刷新</button>
      </div>
      {(user.role === 'dispatcher' || user.role === 'owner') && (
        <div className="row">
          <label>生成周次<select data-testid="generate-week" value={genWeek} onChange={e => setGenWeek(e.target.value)}>{(meta ? meta.weeks : []).map((w: string) => <option key={w} value={w}>{w}</option>)}</select></label>
          <button data-testid="generate-button" onClick={generate} type="button">生成周单</button>
          {genMsg && <span data-testid="generate-message" className="ok">{genMsg}</span>}
        </div>
      )}
      {error && <div role="alert" data-testid="orders-error" className="error">{error}</div>}
      {message && <div data-testid="orders-message" className="ok">{message}</div>}
      {pickError && <div role="alert" data-testid="pick-error" className="error">{pickError}</div>}
      {pickOk && <div data-testid="pick-success" className="ok">{pickOk}</div>}
      <table>
        <thead><tr><th>单号</th><th>周次</th><th>订户</th><th>方案</th><th>状态</th><th>说明</th><th>操作</th></tr></thead>
        <tbody>
          {orders.map(o => (
            <tr key={o.id} data-testid={'order-row-' + o.id}>
              <td>{o.id}</td><td>{o.week}</td><td>{o.subscriber_name}</td><td>{o.plan_name}</td>
              <td data-testid={'order-status-' + o.id}>{o.status}</td><td>{o.status_reason || ''}</td>
              <td>
                {user.role === 'florist' && o.status === 'scheduled' && <button data-testid={'pick-button-' + o.id} type="button" onClick={() => pick(o.id)}>生成配料</button>}
                {user.role === 'subscriber' && o.status === 'out_for_delivery' && (<span><button data-testid={'signature-button-' + o.id} type="button" onClick={() => showCode(o.id)}>查看签收码</button>
                  {codes[o.id] && <strong data-testid={'signature-code-' + o.id} className="code">{codes[o.id]}</strong>}
                  <button data-testid={'confirm-button-' + o.id} type="button" onClick={() => confirm(o.id)}>确认收货</button></span>)}
                {o.receipt && <span data-testid={'receipt-' + o.id} className="muted">{o.receipt.received_name} 已于 {o.receipt.received_at} 签收</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function SchedulePage() {
  const [meta, setMeta] = useState<any>(null);
  const [holds, setHolds] = useState<any[]>([]);
  const [fromWeek, setFromWeek] = useState('');
  const [toWeek, setToWeek] = useState('');
  const [kind, setKind] = useState('pause');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function load() { try { setHolds(await api('/holds')); } catch (err) { setError(errText(err)); } }
  useEffect(() => { api('/meta').then(m => { setMeta(m); const w = m.weeks[1] || m.weeks[0]; setFromWeek(w); setToWeek(w); }).catch(() => undefined); load(); }, []);
  async function submitHold(e: React.FormEvent) {
    e.preventDefault(); setMessage(''); setError('');
    try { await api('/holds', { method: 'POST', body: { from_week: fromWeek, to_week: toWeek, kind } }); setMessage('已记录 ' + kind + '：' + fromWeek + ' 至 ' + toWeek); await load(); }
    catch (err) { setError(errText(err)); }
  }
  async function release() {
    setMessage(''); setError('');
    try { await api('/holds?from_week=' + encodeURIComponent(fromWeek) + '&to_week=' + encodeURIComponent(toWeek), { method: 'DELETE' }); setMessage('已解除 ' + fromWeek + ' 至 ' + toWeek + ' 的暂停或跳过'); await load(); }
    catch (err) { setError(errText(err)); }
  }
  return (
    <section className="card">
      <h2>排期：暂停与跳过</h2>
      <p className="muted">截单前可暂停或跳过未来指定周；恢复不会补造已错过的周次。</p>
      <form className="row" onSubmit={submitHold}>
        <label>起始周<select data-testid="hold-from" value={fromWeek} onChange={e => setFromWeek(e.target.value)}>{(meta ? meta.weeks : []).map((w: string) => <option key={w} value={w}>{w}</option>)}</select></label>
        <label>结束周<select data-testid="hold-to" value={toWeek} onChange={e => setToWeek(e.target.value)}>{(meta ? meta.weeks : []).map((w: string) => <option key={w} value={w}>{w}</option>)}</select></label>
        <label>类型<select data-testid="hold-kind" value={kind} onChange={e => setKind(e.target.value)}><option value="pause">暂停 pause</option><option value="skip">跳过 skip</option></select></label>
        <button data-testid="hold-submit" type="submit">提交暂停或跳过</button>
        <button data-testid="hold-release-submit" type="button" onClick={release}>解除该范围</button>
      </form>
      {error && <div role="alert" data-testid="schedule-error" className="error">{error}</div>}
      {message && <div data-testid="schedule-message" className="ok">{message}</div>}
      <table><thead><tr><th>周次</th><th>类型</th><th>创建时间</th></tr></thead>
        <tbody>{holds.map(h => <tr key={h.week} data-testid={'hold-row-' + h.week}><td>{h.week}</td><td>{h.kind}</td><td>{h.created_at}</td></tr>)}</tbody></table>
    </section>
  );
}

function GiftsPage({ user }: { user: any }) {
  const [orders, setOrders] = useState<any[]>([]);
  const [people, setPeople] = useState<any[]>([]);
  const [designs, setDesigns] = useState<string[]>([]);
  const [gifts, setGifts] = useState<any[]>([]);
  const [orderId, setOrderId] = useState('');
  const [recipientId, setRecipientId] = useState('');
  const [design, setDesign] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  async function load() {
    try {
      const [os, gs] = await Promise.all([api('/orders'), api('/gift-cards')]);
      setOrders(os); setGifts(gs);
      const eligible = os.filter((o: any) => o.status === 'scheduled' || o.status === 'prepared');
      if (eligible.length && !orderId) setOrderId(String(eligible[0].id));
    } catch (err) { setError(errText(err)); }
  }
  useEffect(() => {
    load();
    api('/users?role=subscriber').then(setPeople).catch(() => undefined);
    api('/gift-cards/designs').then(d => { setDesigns(d.designs); setDesign(d.designs[0]); }).catch(() => undefined);
  }, []);
  const eligible = orders.filter(o => o.status === 'scheduled' || o.status === 'prepared');
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setError(''); setOk('');
    const length = Array.from(message.trim()).length;
    if (length === 0) { setError('请填写站内留言'); return; }
    if (length > 120) { setError('留言不能超过 120 字'); return; }
    if (!orderId || !recipientId || !design) { setError('请选择周单、受赠人和卡面'); return; }
    try {
      const card = await api('/gift-cards', { method: 'POST', body: { order_id: Number(orderId), recipient_id: Number(recipientId), design, message } });
      setOk('赠礼卡 ' + card.id + ' 已发出'); setMessage(''); await load();
    } catch (err) { setError(errText(err)); }
  }
  async function revoke(id: number) {
    setError(''); setOk('');
    try { await api('/gift-cards/' + id + '/revoke', { method: 'POST' }); setOk('赠礼卡 ' + id + ' 已撤回'); await load(); } catch (err) { setError(errText(err)); }
  }
  async function resend(id: number) {
    setError(''); setOk('');
    try { const card = await api('/gift-cards/' + id + '/resend', { method: 'POST', body: {} }); setOk('已重发为赠礼卡 ' + card.id); await load(); } catch (err) { setError(errText(err)); }
  }
  return (
    <section className="card">
      <h2>电子赠礼卡</h2>
      <form onSubmit={submit}>
        <div className="row">
          <label>周单<select data-testid="gift-order" value={orderId} onChange={e => setOrderId(e.target.value)}>{eligible.map(o => <option key={o.id} value={String(o.id)}>{o.id} · {o.week} · {o.plan_name}</option>)}</select></label>
          <label>受赠人<select data-testid="gift-recipient" value={recipientId} onChange={e => setRecipientId(e.target.value)}><option value="">请选择</option>{people.map(p => <option key={p.id} value={String(p.id)}>{p.display_name}</option>)}</select></label>
          <label>卡面<select data-testid="gift-design" value={design} onChange={e => setDesign(e.target.value)}>{designs.map(d => <option key={d} value={d}>{d}</option>)}</select></label>
        </div>
        <label>站内留言（不超过 120 字）
          <textarea data-testid="gift-message" rows={3} value={message} onChange={e => setMessage(e.target.value)} />
        </label>
        <div className="muted">已输入 {Array.from(message).length} 字</div>
        <button data-testid="gift-submit" type="submit">发出赠礼卡</button>
      </form>
      {error && <div role="alert" data-testid="gift-error" className="error">{error}</div>}
      {ok && <div data-testid="gift-success" className="ok">{ok}</div>}
      <div className="grid">
        {gifts.map(c => (
          <article className="gift-card" key={c.id} data-testid={'gift-card-' + c.id}>
            <h3>{c.design} · {c.status === 'sent' ? '已发出' : '已撤回'}</h3>
            <p>{c.message}</p>
            <p className="muted">{c.sender_name} 致 {c.recipient_name} · {c.week}</p>
            {c.sender_id === user.id && c.status === 'sent' && <button data-testid={'gift-revoke-' + c.id} type="button" onClick={() => revoke(c.id)}>撤回</button>}
            {c.sender_id === user.id && c.status === 'revoked' && <button data-testid={'gift-resend-' + c.id} type="button" onClick={() => resend(c.id)}>重发</button>}
          </article>
        ))}
      </div>
    </section>
  );
}

function RetentionPage({ user }: { user: any }) {
  const [view, setView] = useState<any>(null);
  const [subs, setSubs] = useState<any[]>([]);
  const [subId, setSubId] = useState('');
  const [choice, setChoice] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [channel, setChannel] = useState('phone');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function loadMine() { try { setView(await api('/retention/me')); } catch (err) { setError(errText(err)); } }
  async function loadStaff(id: string) {
    if (!id) return;
    setError('');
    try { setView(await api('/retention/' + id)); } catch (err) { setError(errText(err)); }
  }
  useEffect(() => {
    if (user.role === 'subscriber') loadMine();
    else { api('/users?role=subscriber').then(list => { setSubs(list); if (list.length) { setSubId(String(list[0].id)); loadStaff(String(list[0].id)); } }).catch(err => setError(errText(err))); }
  }, []);
  async function submitChoice() {
    setError(''); setMessage('');
    if (!choice) { setError('请先选择选项'); return; }
    if (choice === 'confirm_cancel' && !confirm) { setError('请勾选确认退出'); return; }
    try {
      const res = await api('/retention/choose', { method: 'POST', body: { choice, confirm: choice === 'confirm_cancel' ? confirm : false } });
      setMessage('已记录选择：' + choice + (res.cancellation ? '；已停发未截单周单 ' + res.cancellation.cancelled_order_ids.length + ' 张' : ''));
      await loadMine();
    } catch (err) { setError(errText(err)); }
  }
  async function sendContact(e: React.FormEvent) {
    e.preventDefault(); setError(''); setMessage('');
    try { await api('/retention/' + subId + '/contact', { method: 'POST', body: { channel, note } }); setMessage('沟通记录已保存'); setNote(''); }
    catch (err) { setError(errText(err)); }
  }
  return (
    <section className="card">
      <h2>退出与挽留</h2>
      {user.role === 'subscriber' ? (
        <div data-testid="retention-options">
          <p className="muted">暂停、跳过、更换方案与确认退出并列展示；不预选任何选项。</p>
          {(view ? view.options : []).map((o: any) => (
            <label key={o.key} className="choice"><input type="radio" name="retention-choice" data-testid={'retention-choice-' + o.key} value={o.key} checked={choice === o.key} onChange={() => setChoice(o.key)} />{o.label}</label>
          ))}
          {choice === 'confirm_cancel' && (
            <div className="confirm-box">
              <label><input type="checkbox" data-testid="confirm-cancel-checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />我已了解这将停发未来未截单的周单，过往记录保留</label>
            </div>
          )}
          <div className="row">
            <button data-testid="retention-choice-submit" type="button" onClick={submitChoice} disabled={!choice || (choice === 'confirm_cancel' && !confirm)}>提交我的选择</button>
          </div>
          {view && <p className="muted">当前订阅：{view.plan_name || '无'}（{view.subscription_status}）</p>}
        </div>
      ) : (
        <div>
          <div className="row">
            <label>订户<select data-testid="retention-subscriber" value={subId} onChange={e => { setSubId(e.target.value); loadStaff(e.target.value); }}>{subs.map(s => <option key={s.id} value={String(s.id)}>{s.display_name}</option>)}</select></label>
          </div>
          {view && <div data-testid="retention-view"><p>订户 {view.subscriber_name} 当前订阅：{view.plan_name || '无'}（{view.subscription_status}）</p><p className="muted">并列选项：{view.options.map((o: any) => o.label).join('、')}。客服只能记录沟通和发提醒，不能代订户选择。</p></div>}
          <form onSubmit={sendContact}>
            <div className="row">
              <label>渠道<select data-testid="retention-contact-channel" value={channel} onChange={e => setChannel(e.target.value)}><option value="phone">电话</option><option value="wechat">微信</option><option value="email">邮件</option></select></label>
              <label>沟通记录<input data-testid="retention-contact-note" value={note} onChange={e => setNote(e.target.value)} /></label>
              <button data-testid="retention-contact-submit" type="submit">保存沟通记录</button>
            </div>
          </form>
        </div>
      )}
      {error && <div role="alert" data-testid="retention-error" className="error">{error}</div>}
      {message && <div data-testid="retention-message" className="ok">{message}</div>}
    </section>
  );
}

function InventoryPage({ user }: { user: any }) {
  const [inv, setInv] = useState<any>(null);
  const [ledger, setLedger] = useState<any[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [inb, setInb] = useState<any>({ flower_id: '1', batch_no: '', expires_on: '2027-03-01', qty: '10', reason: '' });
  const [wst, setWst] = useState<any>({ batch_id: '1', qty: '1', reason: '' });
  const [adj, setAdj] = useState<any>({ batch_id: '1', delta: '1', reason: '' });
  async function load() {
    try { const [i, l] = await Promise.all([api('/inventory'), api('/inventory/ledger')]); setInv(i); setLedger(l); }
    catch (err) { setError(errText(err)); }
  }
  useEffect(() => { load(); }, []);
  async function post(path: string, body: any, okText: string) {
    setMessage(''); setError('');
    try { await api(path, { method: 'POST', body }); setMessage(okText); await load(); } catch (err) { setError(errText(err)); }
  }
  async function inbound(e: React.FormEvent) { e.preventDefault(); await post('/inventory/inbound', { ...inb, flower_id: Number(inb.flower_id), qty: Number(inb.qty) }, '到货已入账'); }
  async function waste(e: React.FormEvent) { e.preventDefault(); await post('/inventory/waste', { ...wst, batch_id: Number(wst.batch_id), qty: Number(wst.qty) }, '损耗已入账'); }
  async function adjust(e: React.FormEvent) { e.preventDefault(); await post('/inventory/adjust', { ...adj, batch_id: Number(adj.batch_id), delta: Number(adj.delta) }, '盘盈亏调整已追加'); }
  return (
    <section className="card">
      <h2>花材库存与流水</h2>
      {inv && <p className="muted" data-testid="inventory-today">业务日期 {inv.today}</p>}
      {error && <div role="alert" data-testid="inventory-error" className="error">{error}</div>}
      {message && <div data-testid="inventory-message" className="ok">{message}</div>}
      {inv && (
        <table>
          <thead><tr><th>批次</th><th>花材</th><th>有效期</th><th>可用</th><th>状态</th><th>可用判定</th></tr></thead>
          <tbody>{inv.batches.map((b: any) => (
            <tr key={b.id} data-testid={'inventory-row-' + b.id}><td>{b.batch_no}</td><td>{b.flower_name}</td><td>{b.expires_on}</td>
              <td data-testid={'inventory-available-' + b.id}>{b.available_qty}</td><td>{b.status}</td><td>{b.usable ? '可领用' : '禁领用'}</td></tr>
          ))}</tbody>
        </table>
      )}
      {user.role === 'florist' && (
        <div className="forms">
          <form onSubmit={inbound}><h3>到货</h3>
            <label>花材<select data-testid="inbound-flower" value={inb.flower_id} onChange={e => setInb({ ...inb, flower_id: e.target.value })}>{(inv ? inv.flowers : []).map((f: any) => <option key={f.id} value={String(f.id)}>{f.name}</option>)}</select></label>
            <label>批次号<input data-testid="inbound-batch" value={inb.batch_no} onChange={e => setInb({ ...inb, batch_no: e.target.value })} /></label>
            <label>有效期<input data-testid="inbound-expiry" value={inb.expires_on} onChange={e => setInb({ ...inb, expires_on: e.target.value })} /></label>
            <label>数量<input data-testid="inbound-qty" value={inb.qty} onChange={e => setInb({ ...inb, qty: e.target.value })} /></label>
            <label>原因<input data-testid="inbound-reason" value={inb.reason} onChange={e => setInb({ ...inb, reason: e.target.value })} /></label>
            <button data-testid="inbound-submit" type="submit">记录到货</button>
          </form>
          <form onSubmit={waste}><h3>修剪损耗或报废</h3>
            <label>批次<select data-testid="waste-batch" value={wst.batch_id} onChange={e => setWst({ ...wst, batch_id: e.target.value })}>{(inv ? inv.batches : []).map((b: any) => <option key={b.id} value={String(b.id)}>{b.batch_no} · {b.flower_name}</option>)}</select></label>
            <label>数量<input data-testid="waste-qty" value={wst.qty} onChange={e => setWst({ ...wst, qty: e.target.value })} /></label>
            <label>原因<input data-testid="waste-reason" value={wst.reason} onChange={e => setWst({ ...wst, reason: e.target.value })} /></label>
            <button data-testid="waste-submit" type="submit">记录损耗</button>
          </form>
          <form onSubmit={adjust}><h3>盘盈盘亏调整</h3>
            <label>批次<select data-testid="adjust-batch" value={adj.batch_id} onChange={e => setAdj({ ...adj, batch_id: e.target.value })}>{(inv ? inv.batches : []).map((b: any) => <option key={b.id} value={String(b.id)}>{b.batch_no} · {b.flower_name}</option>)}</select></label>
            <label>增减量<input data-testid="adjust-delta" value={adj.delta} onChange={e => setAdj({ ...adj, delta: e.target.value })} /></label>
            <label>原因<input data-testid="adjust-reason" value={adj.reason} onChange={e => setAdj({ ...adj, reason: e.target.value })} /></label>
            <button data-testid="adjust-submit" type="submit">追加调整</button>
          </form>
        </div>
      )}
      <h3>库存流水（最新在前）</h3>
      <table><thead><tr><th>流水</th><th>批次</th><th>花材</th><th>增减</th><th>类型</th><th>原因</th><th>操作人</th></tr></thead>
        <tbody>{ledger.map(l => <tr key={l.id} data-testid={'ledger-row-' + l.id}><td>{l.id}</td><td>{l.batch_no}</td><td>{l.flower_name}</td><td>{l.delta}</td><td>{l.kind}</td><td>{l.reason}</td><td>{l.actor_name}</td></tr>)}</tbody></table>
    </section>
  );
}

function RoutesPage({ user }: { user: any }) {
  const [routes, setRoutes] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [drivers, setDrivers] = useState<any[]>([]);
  const [meta, setMeta] = useState<any>(null);
  const [routeWeek, setRouteWeek] = useState('');
  const [driverId, setDriverId] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [codes, setCodes] = useState<Record<number, string>>({});
  const [reasons, setReasons] = useState<Record<number, string>>({});
  async function load() {
    try {
      if (user.role === 'driver') setRoutes(await api('/routes/mine'));
      else {
        const [rs, os, ds, mt] = await Promise.all([api('/routes'), api('/orders?status=prepared'), api('/users?role=driver'), api('/meta')]);
        setRoutes(rs); setOrders(os); setDrivers(ds); setMeta(mt);
        if (!driverId && ds.length) setDriverId(String(ds[0].id));
        if (!routeWeek && mt.weeks.length) setRouteWeek(mt.weeks[0]);
      }
    } catch (err) { setError(errText(err)); }
  }
  useEffect(() => { load(); }, []);
  function toggle(id: number) { setPicked(picked.includes(id) ? picked.filter(x => x !== id) : [...picked, id]); }
  async function createRoute(e: React.FormEvent) {
    e.preventDefault(); setMessage(''); setError('');
    try { const r = await api('/routes', { method: 'POST', body: { week: routeWeek, driver_id: Number(driverId), order_ids: picked } }); setMessage('路线 ' + r.id + ' 已编排并指派给 ' + r.driver_name); setPicked([]); await load(); }
    catch (err) { setError(errText(err)); }
  }
  async function depart(id: number) {
    setMessage(''); setError('');
    try { await api('/routes/' + id + '/depart', { method: 'POST' }); setMessage('路线 ' + id + ' 已出发'); await load(); } catch (err) { setError(errText(err)); }
  }
  async function deliver(id: number) {
    setMessage(''); setError('');
    try { await api('/orders/' + id + '/deliver', { method: 'POST', body: { code: codes[id] || '' } }); setMessage('周单 ' + id + ' 已签收'); await load(); } catch (err) { setError(errText(err)); }
  }
  async function reject(id: number) {
    setMessage(''); setError('');
    try { await api('/orders/' + id + '/reject', { method: 'POST', body: { reason: reasons[id] || '' } }); setMessage('周单 ' + id + ' 已拒收'); await load(); } catch (err) { setError(errText(err)); }
  }
  async function reschedule(id: number) {
    setMessage(''); setError('');
    try { await api('/orders/' + id + '/reschedule', { method: 'POST', body: { reason: reasons[id] || '' } }); setMessage('周单 ' + id + ' 已改约'); await load(); } catch (err) { setError(errText(err)); }
  }
  return (
    <section className="card">
      <h2>{user.role === 'driver' ? '我的路线' : '配送路线编排'}</h2>
      {error && <div role="alert" data-testid="route-error" className="error">{error}</div>}
      {message && <div data-testid="route-message" className="ok">{message}</div>}
      {user.role === 'dispatcher' && (
        <form onSubmit={createRoute}>
          <div className="row">
            <label>周次<select data-testid="route-week" value={routeWeek} onChange={e => setRouteWeek(e.target.value)}>{(meta ? meta.weeks : []).map((w: string) => <option key={w} value={w}>{w}</option>)}</select></label>
            <label>配送员<select data-testid="route-driver" value={driverId} onChange={e => setDriverId(e.target.value)}>{drivers.map(d => <option key={d.id} value={String(d.id)}>{d.display_name}</option>)}</select></label>
          </div>
          <table><thead><tr><th>选</th><th>单号</th><th>周次</th><th>订户</th><th>方案</th></tr></thead>
            <tbody>{orders.map(o => <tr key={o.id}><td><input type="checkbox" data-testid={'route-order-' + o.id} checked={picked.includes(o.id)} onChange={() => toggle(o.id)} /></td><td>{o.id}</td><td>{o.week}</td><td>{o.subscriber_name}</td><td>{o.plan_name}</td></tr>)}</tbody></table>
          <button data-testid="route-create" type="submit">创建路线</button>
        </form>
      )}
      {routes.map((r: any) => (
        <article className="route-card" key={r.id} data-testid={'route-row-' + r.id}>
          <h3>路线 {r.id} · {r.week} · {r.driver_name} · {r.status}</h3>
          {(user.role === 'driver' && r.status === 'planned') && <button data-testid={'depart-button-' + r.id} type="button" onClick={() => depart(r.id)}>出发</button>}
          {r.stops.map((s: any) => (
            <div key={s.order_id} data-testid={'stop-' + s.order_id} className="stop">
              <span>顺序 {s.sequence} · 周单 {s.order_id} · {s.subscriber_name} · {s.status}</span>
              {user.role === 'driver' && s.status === 'out_for_delivery' && (
                <span>
                  <input aria-label="签收码" data-testid={'deliver-code-' + s.order_id} value={codes[s.order_id] || ''} onChange={e => setCodes({ ...codes, [s.order_id]: e.target.value })} />
                  <button data-testid={'deliver-button-' + s.order_id} type="button" onClick={() => deliver(s.order_id)}>签收</button>
                  <input aria-label="拒收或改约原因" data-testid={'reject-reason-' + s.order_id} value={reasons[s.order_id] || ''} onChange={e => setReasons({ ...reasons, [s.order_id]: e.target.value })} />
                  <button data-testid={'reject-button-' + s.order_id} type="button" onClick={() => reject(s.order_id)}>拒收</button>
                  <button data-testid={'reschedule-button-' + s.order_id} type="button" onClick={() => reschedule(s.order_id)}>改约</button>
                </span>
              )}
            </div>
          ))}
        </article>
      ))}
    </section>
  );
}

function AuditPage() {
  const [items, setItems] = useState<any[]>([]);
  const [error, setError] = useState('');
  async function load() { try { setItems(await api('/audit?limit=200')); } catch (err) { setError(errText(err)); } }
  useEffect(() => { load(); }, []);
  return (
    <section className="card">
      <h2>只追加审计</h2>
      {error && <div role="alert" className="error">{error}</div>}
      <button data-testid="audit-refresh" type="button" onClick={load}>刷新</button>
      <table><thead><tr><th>编号</th><th>操作者</th><th>角色</th><th>动作</th><th>对象</th><th>结果</th><th>请求编号</th><th>时间</th></tr></thead>
        <tbody>{items.map(a => <tr key={a.id} data-testid={'audit-row-' + a.id}><td>{a.id}</td><td>{a.actor_id || '系统'}</td><td>{a.actor_role}</td><td>{a.action}</td><td>{a.object_type} {a.object_id === null ? '' : a.object_id}</td><td data-testid={'audit-outcome-' + a.id}>{a.outcome}</td><td>{a.request_id}</td><td>{a.created_at}</td></tr>)}</tbody></table>
    </section>
  );
}

const TABS: Record<string, { key: string; label: string }[]> = {
  subscriber: [{ key: 'orders', label: '我的周历' }, { key: 'schedule', label: '暂停与跳过' }, { key: 'gifts', label: '赠礼卡' }, { key: 'retention', label: '退出与挽留' }],
  florist: [{ key: 'orders', label: '周单配料' }, { key: 'inventory', label: '花材库存' }],
  dispatcher: [{ key: 'orders', label: '周单与排期' }, { key: 'routes', label: '配送路线' }],
  driver: [{ key: 'routes', label: '我的路线' }],
  support: [{ key: 'retention', label: '退出挽留' }],
  owner: [{ key: 'orders', label: '周单总览' }, { key: 'inventory', label: '花材库存' }, { key: 'retention', label: '退出挽留' }, { key: 'audit', label: '审计' }],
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
      <header>
        <strong>青岚鲜花周配送台</strong>
        <span data-testid="current-user">{user.display_name} · {ROLE_LABEL[user.role] || user.role}</span>
        <button data-testid="logout-button" type="button" onClick={logout}>退出登录</button>
      </header>
      <nav>{tabs.map(t => <button key={t.key} data-testid={'nav-' + t.key} className={tab === t.key ? 'active' : ''} type="button" onClick={() => setTab(t.key)}>{t.label}</button>)}</nav>
      <main>
        {tab === 'orders' && <OrdersPage user={user} />}
        {tab === 'schedule' && <SchedulePage />}
        {tab === 'gifts' && <GiftsPage user={user} />}
        {tab === 'retention' && <RetentionPage user={user} />}
        {tab === 'inventory' && <InventoryPage user={user} />}
        {tab === 'routes' && <RoutesPage user={user} />}
        {tab === 'audit' && <AuditPage />}
      </main>
    </div>
  );
}

export default App;
