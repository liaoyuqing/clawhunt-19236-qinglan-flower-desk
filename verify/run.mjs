import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { VERIFY_DIR, REPO_DIR, sanitize, targetDir, pythonExe, LOOP } from './lib/harness.mjs';

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
const suite = arg('suite', 'all');
const target = path.resolve(VERIFY_DIR, arg('target', '../reference'));
const logPath = arg('log', '');
const jsonPath = arg('json', '');
const filesArg = arg('files', '');
const shotDir = arg('shots', path.join(VERIFY_DIR, 'evidence', 'screenshots'));

const allFiles = fs.readdirSync(path.join(VERIFY_DIR, 'tests')).filter((f) => f.endsWith('.test.mjs')).sort();
let files = allFiles;
if (suite === 'api') files = files.filter((f) => f.startsWith('api-'));
if (suite === 'ui') files = files.filter((f) => f.startsWith('ui-'));
if (filesArg) {
  const wanted = filesArg.split(',').map((x) => x.trim()).filter(Boolean);
  files = files.filter((f) => wanted.includes(f) || wanted.includes(f.replace('.test.mjs', '')));
}
if (!files.length) { console.error('no verifier test files selected'); process.exit(2); }

const env = { ...process.env, QINGLAN_TARGET: target, QINGLAN_SHOT_DIR: shotDir, QINGLAN_PYTHON: pythonExe(), NODE_OPTIONS: '' };
delete env.NODE_TEST_CONTEXT;
const started = Date.now();
const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', ...files.map((f) => path.join('tests', f))], { cwd: VERIFY_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d.toString(); });
child.stderr.on('data', (d) => { out += d.toString(); });
const code = await new Promise((resolve) => child.on('exit', (c) => resolve(c === null ? 1 : c)));
const elapsed = Date.now() - started;
let clean = sanitize(out);
clean = clean.replace(/file:\/\/[^\s)]+/g, (m) => m.replace(/^file:\/\//, '').replace(/^[A-Za-z]:\//, ''));
const cases = [];
for (const line of clean.split(/\r?\n/)) {
  const m = line.match(/^(ok|not ok) (\d+) - (.*)$/);
  if (m) cases.push({ ok: m[1] === 'ok', name: m[3].replace(/\s+#.*$/, '').trim() });
}
function count(label) {
  const m = clean.match(new RegExp('^# ' + label + ' (\\d+)$', 'm'));
  return m ? Number(m[1]) : null;
}
const total = count('tests') ?? cases.length;
const pass = count('pass') ?? cases.filter((c) => c.ok).length;
const fail = count('fail') ?? cases.filter((c) => !c.ok).length;
const skipped = count('skipped') ?? 0;
const relTarget = path.relative(REPO_DIR, target).replace(/\\/g, '/');
const summary = { suite, target: relTarget.startsWith('..') ? '<variant>' : (relTarget || '.'), files, tests: total, pass, fail, skipped, exit_code: code, duration_ms: elapsed, cases };
const tail = clean.split(/\r?\n/).slice(-18).join('\n');
const header = ['target=' + summary.target, 'suite=' + suite, 'files=' + files.join(','), 'exit_code=' + code, 'tests=' + total, 'pass=' + pass, 'fail=' + fail, 'skipped=' + skipped, 'duration_ms=' + elapsed].join(' | ');
const fullLog = header + '\n\n' + clean;
if (logPath) { fs.mkdirSync(path.dirname(path.resolve(logPath)), { recursive: true }); fs.writeFileSync(logPath, fullLog + '\n', 'utf8'); }
if (jsonPath) { fs.mkdirSync(path.dirname(path.resolve(jsonPath)), { recursive: true }); fs.writeFileSync(jsonPath, JSON.stringify(summary, null, 2) + '\n', 'utf8'); }
console.log(header);
console.log(tail);
process.exit(code);
