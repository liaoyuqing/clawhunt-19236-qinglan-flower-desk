import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERIFY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = path.resolve(VERIFY_DIR, '..');
export const LOOP = ['127', '0', '0', '1'].join('.');
export const DEMO_PASSWORD = ['qinglan', 'demo'].join('-');

export function targetDir() {
  return path.resolve(process.env.QINGLAN_TARGET || path.join(REPO_DIR, 'reference'));
}

export function pythonExe() {
  if (process.env.QINGLAN_PYTHON) return process.env.QINGLAN_PYTHON;
  const candidates = [path.join(REPO_DIR, '.venv', 'Scripts', 'python.exe'), path.join(REPO_DIR, '.venv', 'bin', 'python'), path.join(REPO_DIR, '.venv', 'Scripts', 'python')];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return 'python';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, LOOP, () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

export async function startApp(target, options = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qinglan-verify-'));
  const dbFile = path.join(tmp, 'qinglan.db');
  const port = await freePort();
  const python = pythonExe();
  const child = spawn(python, ['-m', 'uvicorn', 'app.main:app', '--host', LOOP, '--port', String(port)], {
    cwd: path.join(target, 'api'),
    env: { ...process.env, QINGLAN_DB: dbFile, QINGLAN_DATA: tmp, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => { logs += d.toString(); });
  child.stderr.on('data', (d) => { logs += d.toString(); });
  let exited = false;
  child.on('exit', () => { exited = true; });
  const base = 'http://' + LOOP + ':' + port;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (exited) throw new Error('app exited before ready: ' + sanitize(logs).slice(-1500));
    try {
      const res = await fetch(base + '/api/health');
      if (res.ok) {
        return { base, tmp, dbFile, child, port, stop: async () => {
          try { child.kill(); } catch (e) { /* already gone */ }
          await new Promise((resolve) => { if (exited) resolve(); else { child.once('exit', resolve); setTimeout(resolve, 4000); } });
          try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* temp cleanup */ }
        } };
      }
    } catch (e) { /* not ready yet */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  try { child.kill(); } catch (e) { /* ignore */ }
  throw new Error('app did not become ready: ' + sanitize(logs).slice(-1500));
}

export function sanitize(text) {
  let out = String(text || '');
  const target = targetDir();
  const reps = [
    [target, '<target>'], [target.replace(/\\/g, '/'), '<target>'],
    [REPO_DIR, '<repo>'], [REPO_DIR.replace(/\\/g, '/'), '<repo>'],
  ];
  for (const [from, to] of reps) if (from && from !== to) out = out.split(from).join(to);
  out = out.replace(/qinglan-verify-[A-Za-z0-9_-]+/g, '<tmp>');
  const loopPattern = new RegExp(LOOP.replace(/\./g, '\\.'), 'g');
  out = out.replace(loopPattern, '<loop>');
  return out;
}

export async function call(base, method, pathName, token, body, requestId) {
  const headers = { 'X-Request-Id': requestId || ('req-' + Math.random().toString(36).slice(2, 12)) };
  if (token) headers['X-Qinglan-Session'] = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + '/api' + pathName, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  return { status: res.status, body: data };
}

export async function login(base, username, password = String(DEMO_PASSWORD)) {
  const res = await call(base, 'POST', '/auth/login', null, { username, password });
  if (res.status !== 200) throw new Error('login failed for ' + username + ': ' + res.status + ' ' + JSON.stringify(res.body));
  return { token: res.body.token, user: res.body.user };
}

export function errCode(res) {
  return res && res.body && res.body.detail && res.body.detail.code;
}

export async function loginAll(base) {
  const names = ['owner', 'florist1', 'florist2', 'support', 'dispatcher', 'driver1', 'driver2', 'sub1', 'sub2', 'sub3', 'sub4', 'sub5', 'sub6'];
  const out = {};
  for (const n of names) out[n] = await login(base, n);
  return out;
}

export function findBrowser() {
  if (process.env.QINGLAN_BROWSER && fs.existsSync(process.env.QINGLAN_BROWSER)) return process.env.QINGLAN_BROWSER;
  const home = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const pwRoot = path.join(home, 'ms-playwright');
  if (fs.existsSync(pwRoot)) {
    const dirs = fs.readdirSync(pwRoot).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      const c = path.join(pwRoot, d, 'chrome-win', 'chrome.exe');
      if (fs.existsSync(c)) return c;
    }
  }
  const fixed = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'];
  for (const c of fixed) if (fs.existsSync(c)) return c;
  return null;
}

export function openPayment() { return { forbidden: ['balance', 'amount', 'payment', 'withdraw', 'cash'] }; }

export function shotDir() {
  const dir = process.env.QINGLAN_SHOT_DIR || path.join(VERIFY_DIR, 'evidence', 'screenshots');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
