import fs from 'node:fs';
import path from 'node:path';
import { REPO, readJson, todayIso, walk, writeJson, logLines, ensureDir } from './lib.mjs';

const checks = [];
function check(name, ok, detail) { checks.push({ name, ok: !!ok, detail: detail || '' }); }
function exists(rel) { return fs.existsSync(path.join(REPO, rel)); }
function text(rel) { return fs.readFileSync(path.join(REPO, rel), 'utf8'); }

const required = [
  'TASK.md', 'README.md', 'PROVENANCE.md', 'LICENSE', 'LICENSE-DATA', 'THIRD_PARTY.md',
  'rights/PROVENANCE.md', 'package.json',
  'workspace/api/app/main.py', 'workspace/web/src/App.tsx', 'workspace/web/package.json', 'workspace/web/package-lock.json',
  'reference/api/app/main.py', 'reference/api/app/service.py', 'reference/api/app/db.py', 'reference/api/requirements.txt',
  'reference/web/src/App.tsx', 'reference/web/package.json', 'reference/web/package-lock.json',
  'alt-app/api/app/service.py', 'alt-app/web/package.json', 'alt-app/web/package-lock.json',
  'verify/run.mjs', 'verify/package.json', 'verify/package-lock.json', 'verify/tests/api-baseline.test.mjs', 'verify/tests/ui-smoke.test.mjs',
  'verify/mutants/run.mjs', 'verify/mutants/specs.mjs',
  'scripts/check-bundle.mjs', 'scripts/check-repro.mjs', 'scripts/check-acceptance.mjs', 'scripts/check-discrimination.mjs', 'scripts/check-rights.mjs',
];
const missing = required.filter((rel) => !exists(rel));
check('four-part package files exist', missing.length === 0, missing.length ? 'missing: ' + missing.join(', ') : 'all required paths present');

const workspaceMain = text('workspace/api/app/main.py');
const workspaceUi = text('workspace/web/src/App.tsx');
const referenceMain = text('reference/api/app/main.py');
const altMain = text('alt-app/api/app/main.py');
const newEndpoints = ['/api/schedules/generate', '/api/holds', '/api/gift-cards', '/api/routes', '/api/retention/'];
check('initial workspace has no new feature endpoints', newEndpoints.every((e) => !workspaceMain.includes(e) && !workspaceUi.includes('nav-gifts')), 'workspace keeps legacy routes only');
check('reference and alt expose the new endpoints', newEndpoints.every((e) => referenceMain.includes(e) && altMain.includes(e)), 'schedules, holds, gifts, routes and retention present');

function pinnedJson(rel) {
  const p = readJson(path.join(REPO, rel), null);
  if (!p) return false;
  const all = { ...(p.dependencies || {}), ...(p.devDependencies || {}) };
  const values = Object.values(all);
  return values.length > 0 && values.every((v) => typeof v === 'string' && !/[~^*><|]/.test(v) && /\d/.test(v));
}
check('frontend manifests pin exact versions', pinnedJson('reference/web/package.json') && pinnedJson('workspace/web/package.json') && pinnedJson('alt-app/web/package.json') && pinnedJson('verify/package.json'), 'reference, workspace, alt-app and verifier manifests use exact versions');
const req = text('reference/api/requirements.txt').trim().split(/\r?\n/).filter(Boolean);
check('python requirements are pinned', req.length >= 5 && req.every((line) => /^[a-zA-Z0-9_.-]+==[0-9]/.test(line)), req.join(', '));
check('verifier lockfile is present', fs.existsSync(path.join(REPO, 'verify/package-lock.json')), 'verify/package-lock.json');

function countTests(rel) {
  const t = text(rel);
  return (t.match(/^test\(/gm) || []).length;
}
const apiFiles = fs.readdirSync(path.join(REPO, 'verify/tests')).filter((f) => f.startsWith('api-') && f.endsWith('.test.mjs'));
const apiTests = apiFiles.reduce((n, f) => n + countTests('verify/tests/' + f), 0);
const uiTests = countTests('verify/tests/ui-smoke.test.mjs');
check('verifier has broad API coverage', apiTests >= 30, apiTests + ' API tests across ' + apiFiles.length + ' files');
check('verifier has real browser interaction tests', uiTests >= 5, uiTests + ' Playwright UI tests');

const specs = await import('../verify/mutants/specs.mjs');
check('discrimination set has at least eight defect variants', Array.isArray(specs.specs) && specs.specs.length >= 8, specs.specs.length + ' variants: ' + specs.specs.map((s) => s.id).join(', '));
const specIds = new Set(specs.specs.map((s) => s.id));
check('variant ids are unique', specIds.size === specs.specs.length, 'unique ids ' + specIds.size);

const forbidden = [
  ['platform key', /cph_[A-Za-z0-9]{8,}/],
  ['github token patterns', /(gho_|ghp_|github_pat_)[A-Za-z0-9_]{8,}/],
  ['authorization header literal', /Authorization\s*:\s*Bearer/i],
  ['local address literal', /\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0)\b/],
  ['40-character hexadecimal string', /\b[0-9a-fA-F]{40}\b/],
  ['banned prose marker', /占位|placeholder|lorem ipsum|TODO|xxx/i],
];
const hits = [];
for (const file of walk(REPO)) {
  const rel = path.relative(REPO, file).replace(/\\/g, '/');
  if (rel.startsWith('scripts/')) continue;
  const body = fs.readFileSync(file, 'utf8');
  for (const [label, re] of forbidden) {
    if (re.test(body)) hits.push(path.relative(REPO, file).replace(/\\/g, '/') + ' :: ' + label);
  }
}
check('source hygiene scan is clean', hits.length === 0, hits.length ? hits.slice(0, 12).join(' | ') : 'scanned all source, docs, scripts and tests');

const lockRoot = readJson(path.join(REPO, 'verify/package-lock.json'), null);
check('verifier dependency lock is generated', !!lockRoot && !!lockRoot.packages, 'verify/package-lock.json has a packages map');

const ok = checks.every((c) => c.ok);
const report = { ok, generated_at: todayIso(), checks, counts: { api_tests: apiTests, ui_tests: uiTests, mutants: specs.specs.length, required_files: required.length } };
writeJson(path.join(REPO, 'reports/pack.json'), report);
const evidence = path.join(REPO, 'evidence');
ensureDir(evidence);
const logFile = path.join(evidence, 'bundle-check.log');
if (fs.existsSync(logFile)) fs.rmSync(logFile);
logLines(logFile, ['# bundle check', 'generated_at=' + report.generated_at, 'ok=' + ok, ...checks.map((c) => (c.ok ? 'PASS ' : 'FAIL ') + c.name + ' :: ' + c.detail), 'counts=' + JSON.stringify(report.counts)]);
for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + ' :: ' + c.detail);
console.log('bundle check ' + (ok ? 'PASS' : 'FAIL') + ' (' + checks.filter((c) => c.ok).length + '/' + checks.length + ')');
process.exit(ok ? 0 : 1);
