import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { REPO, LOOP, ensureDir, logLines, requirePython, tail, todayIso, writeJson, runNode } from './lib.mjs';

const python = requirePython();
const evidence = ensureDir(path.join(REPO, 'evidence'));
const logFile = path.join(evidence, 'repro.log');
if (fs.existsSync(logFile)) fs.rmSync(logFile);
const report = { ok: false, generated_at: todayIso(), runtime: {}, runs: [] };

function sanitize(text, tmp) {
  let out = String(text || '');
  out = out.split(tmp).join('<tmp>').split(REPO).join('<repo>');
  out = out.split(LOOP).join('<loop>');
  out = out.replace(/qinglan-repro-[A-Za-z0-9_-]+/g, '<tmp>');
  return out;
}
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer(); srv.on('error', reject);
    srv.listen(0, LOOP, () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
async function api(base, method, pathName, token, body) {
  const headers = { 'X-Request-Id': 'repro-' + Math.random().toString(36).slice(2, 10) };
  if (token) headers['X-Qinglan-Session'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + '/api' + pathName, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  const raw = await res.text();
  try { json = raw ? JSON.parse(raw) : null; } catch (e) { json = null; }
  return { status: res.status, body: json };
}
const DEMO_PASSWORD = ['qinglan', 'demo'].join('-');
async function login(base, username) {
  const r = await api(base, 'POST', '/auth/login', null, { username, password: String(DEMO_PASSWORD) });
  if (r.status !== 200) throw new Error('login failed: ' + r.status);
  return r.body.token;
}
async function oneRun(label) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qinglan-repro-'));
  const appDir = path.join(tmp, 'api');
  ensureDir(path.join(appDir, 'app'));
  for (const name of ['__init__.py', 'db.py', 'main.py']) fs.copyFileSync(path.join(REPO, 'workspace/api/app', name), path.join(appDir, 'app', name));
  fs.copyFileSync(path.join(REPO, 'workspace/api/requirements.txt'), path.join(appDir, 'requirements.txt'));
  const port = await freePort();
  const base = 'http://' + LOOP + ':' + port;
  let logs = '';
  const child = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', LOOP, '--port', String(port)], { cwd: appDir, env: { ...process.env, QINGLAN_DB: path.join(tmp, 'qinglan.db'), QINGLAN_DATA: tmp, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });
  let exited = false;
  child.on('exit', () => { exited = true; });
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: detail || '' });
  try {
    const deadline = Date.now() + 45000;
    let ready = false;
    while (Date.now() < deadline && !exited) {
      try { const h = await fetch(base + '/api/health'); if (h.ok) { ready = true; break; } } catch (e) { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 120));
    }
    add('starts on a fresh temp database and loopback port', ready, ready ? 'health returned ok' : 'startup timed out');
    if (!ready) throw new Error('startup failed: ' + sanitize(tail(logs, 20), tmp));
    const sub = await login(base, 'sub1');
    const florist = await login(base, 'florist1');
    const owner = await login(base, 'owner');
    const orders = await api(base, 'GET', '/orders', sub);
    add('subscriber reads own 9 seeded weekly orders', orders.status === 200 && orders.body.length === 9, 'status=' + orders.status + ' count=' + (orders.body ? orders.body.length : 'n/a'));
    const w1 = await api(base, 'GET', '/orders?week=2027-W01', sub);
    add('week filter works on the legacy calendar', w1.status === 200 && w1.body.length === 1 && w1.body[0].week === '2027-W01', 'status=' + w1.status + ' count=' + (w1.body ? w1.body.length : 'n/a'));
    const inv = await api(base, 'GET', '/inventory', florist);
    add('florist reads 13 seeded batches', inv.status === 200 && inv.body.batches.length === 13, 'status=' + inv.status + ' batches=' + (inv.body && inv.body.batches ? inv.body.batches.length : 'n/a'));
    const audit = await api(base, 'GET', '/audit', owner);
    add('owner reads the seeded audit entry', audit.status === 200 && Array.isArray(audit.body) && audit.body.some((a) => a.action === 'seed'), 'status=' + audit.status);
    const holds = await api(base, 'POST', '/holds', sub, { from_week: '2027-W02', to_week: '2027-W02', kind: 'pause' });
    const gifts = await api(base, 'GET', '/gift-cards', sub);
    const gen = await api(base, 'POST', '/schedules/generate', owner, { week: '2027-W02' });
    const mine = await api(base, 'GET', '/routes/mine', florist);
    const absent = [holds.status, gifts.status, gen.status, mine.status].every((s) => s === 404);
    add('new feature endpoints are not implemented in the initial workspace', absent, 'hold=' + holds.status + ' gifts=' + gifts.status + ' generate=' + gen.status + ' routes=' + mine.status);
    report.runs.push({ label, ok: checks.every((c) => c.ok), checks });
  } catch (e) {
    add('run completed', false, sanitize(String(e && e.message || e), tmp));
    report.runs.push({ label, ok: false, checks });
  } finally {
    try { child.kill(); } catch (e) { /* process may already be gone */ }
    await new Promise((resolve) => { if (exited) resolve(); else { child.once('exit', resolve); setTimeout(resolve, 4000); } });
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  }
  const ok = checks.every((c) => c.ok);
  logLines(logFile, ['## run ' + label, ...checks.map((c) => (c.ok ? 'PASS ' : 'FAIL ') + c.name + ' :: ' + c.detail)]);
  console.log(label + ': ' + (ok ? 'PASS' : 'FAIL') + ' (' + checks.filter((c) => c.ok).length + '/' + checks.length + ')');
}
try {
  await oneRun('run-1');
  await oneRun('run-2');
  const pyv = spawnSync(python, ['--version'], { encoding: 'utf8' });
  report.runtime = { node: process.version, python: (pyv.stdout || pyv.stderr || '').trim(), os: process.platform };
  report.ok = report.runs.length === 2 && report.runs.every((r) => r.ok);
  report.note = 'two independent fresh temp copies of workspace/api were started on separate loopback ports with deterministic seed data';
} catch (e) {
  report.ok = false; report.error = sanitize(String(e && e.message || e), '');
}
logLines(logFile, ['ok=' + report.ok, 'runtime=' + JSON.stringify(report.runtime)]);
writeJson(path.join(REPO, 'reports/repro.json'), report);
console.log('repro check ' + (report.ok ? 'PASS' : 'FAIL'));
process.exit(report.ok ? 0 : 1);
