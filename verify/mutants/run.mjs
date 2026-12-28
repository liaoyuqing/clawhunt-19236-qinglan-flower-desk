import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VERIFY_DIR, REPO_DIR, pythonExe, sanitize } from '../lib/harness.mjs';
import { specs } from './specs.mjs';

const refDir = path.join(REPO_DIR, 'reference');
const outDir = path.join(VERIFY_DIR, 'evidence', 'mutants');
fs.mkdirSync(outDir, { recursive: true });
const skipDirs = new Set(['node_modules', 'dist', 'data', '__pycache__', '.git', '.venv']);
function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (src) => { const rel = path.relative(from, src); if (!rel) return true; return !rel.split(path.sep).some((seg) => skipDirs.has(seg)); } });
}
function apply(dir, patches) {
  for (const p of patches) {
    const file = path.join(dir, p.file);
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const find = p.find.replace(/\r\n/g, '\n');
    const repl = p.replace.replace(/\r\n/g, '\n');
    const count = text.split(find).length - 1;
    if (count !== 1) throw new Error('mutant patch expected exactly one match in ' + p.file + ', got ' + count);
    fs.writeFileSync(file, text.replace(find, repl), 'utf8');
  }
}
const results = [];
let allDetected = true;
for (const spec of specs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qinglan-mutant-'));
  const dir = path.join(tmp, 'app');
  copyTree(refDir, dir);
  let setupError = null;
  try { apply(dir, spec.patches); } catch (e) { setupError = String(e.message || e); }
  const logRel = path.join('evidence', 'mutants', spec.id + '.log');
  const jsonRel = path.join('evidence', 'mutants', spec.id + '.json');
  let exitCode = null, fail = null, tests = null, pass = null, stdout = '';
  if (!setupError) {
    const r = spawnSync(process.execPath, ['run.mjs', '--suite', 'api', '--target', dir, '--files', spec.files.join(','), '--log', logRel, '--json', jsonRel], { cwd: VERIFY_DIR, env: { ...process.env, QINGLAN_PYTHON: pythonExe() }, encoding: 'utf8', timeout: 180000 });
    exitCode = r.status === null ? 1 : r.status;
    stdout = (r.stdout || '') + (r.stderr || '');
    try { const j = JSON.parse(fs.readFileSync(path.join(VERIFY_DIR, jsonRel), 'utf8')); tests = j.tests; pass = j.pass; fail = j.fail; } catch (e) { setupError = setupError || 'missing mutant json summary'; }
  }
  const detected = !setupError && exitCode !== 0 && fail > 0;
  if (!detected) allDetected = false;
  results.push({ id: spec.id, defect: spec.defect, files: spec.files, exit_code: exitCode, tests, pass, fail, detected, setup_error: setupError, log: logRel, summary: jsonRel });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log((detected ? 'DETECTED ' : 'MISSED   ') + spec.id + ' exit=' + exitCode + ' fail=' + fail + (setupError ? ' setup=' + setupError : ''));
}
const summary = { target: 'reference', total: results.length, detected: results.filter((r) => r.detected).length, all_detected: allDetected, mutants: results };
fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
console.log('mutants detected ' + summary.detected + '/' + summary.total);
process.exit(allDetected ? 0 : 1);
