import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERIFY = path.join(REPO, 'verify');
export const LOOP = ['127', '0', '0', '1'].join('.');

export function findPython() {
  if (process.env.QINGLAN_PYTHON && fs.existsSync(process.env.QINGLAN_PYTHON)) return process.env.QINGLAN_PYTHON;
  for (const c of [path.join(REPO, '.venv', 'Scripts', 'python.exe'), path.join(REPO, '.venv', 'bin', 'python')]) if (fs.existsSync(c)) return c;
  return null;
}

export function requirePython() {
  const py = findPython();
  if (!py) {
    console.error('Python runtime with FastAPI is missing. Create a virtual environment: python -m venv .venv; .venv/Scripts/pip install -r reference/api/requirements.txt (or use .venv/bin/pip on POSIX), or set QINGLAN_PYTHON.');
    process.exit(2);
  }
  return py;
}

export function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return fallback; }
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

export function runNode(args, options = {}) {
  const env = { ...process.env, ...(options.env || {}) };
  const r = spawnSync(process.execPath, args, { cwd: options.cwd || REPO, env, encoding: 'utf8', timeout: options.timeout || 900000 });
  return { status: r.status === null ? 1 : r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

export function logLines(file, lines) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, lines.join('\n') + '\n', 'utf8');
}

export function tail(text, n = 12) { return String(text || '').trim().split(/\r?\n/).slice(-n).join('\n'); }

export function todayIso() { return new Date().toISOString(); }

export const SOURCE_EXT = new Set(['.md', '.py', '.ts', '.tsx', '.js', '.mjs', '.json', '.css', '.html', '.txt', '.csv', '.yml', '.yaml']);
export const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.venv', 'data', 'evidence', 'reports', '__pycache__', '.pytest_cache', '.tmp']);

export function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && SOURCE_EXT.has(path.extname(entry.name).toLowerCase()) && path.basename(entry.name) !== 'package-lock.json') out.push(full);
  }
  return out;
}
