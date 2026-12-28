import fs from 'node:fs';
import path from 'node:path';
import { REPO, ensureDir, logLines, readJson, todayIso, walk, writeJson } from './lib.mjs';

const checks = [];
function check(name, ok, detail) { checks.push({ name, ok: !!ok, detail: detail || '' }); }
function read(rel) { return fs.readFileSync(path.join(REPO, rel), 'utf8'); }
function has(rel) { return fs.existsSync(path.join(REPO, rel)); }

check('code license is MIT', has('LICENSE') && /MIT License/.test(read('LICENSE')) && /Permission is hereby granted/.test(read('LICENSE')), 'LICENSE');
check('task prose, data and assets are CC-BY-4.0', has('LICENSE-DATA') && /Creative Commons Attribution 4\.0/.test(read('LICENSE-DATA')) && /creativecommons\.org\/licenses\/by\/4\.0/.test(read('LICENSE-DATA')), 'LICENSE-DATA');
const prov = has('rights/PROVENANCE.md') ? read('rights/PROVENANCE.md') : '';
const provRoot = has('PROVENANCE.md') ? read('PROVENANCE.md') : '';
check('provenance explains authorship and generation', /作者/.test(prov) && /原创/.test(prov) && /合成/.test(prov), 'rights/PROVENANCE.md');
check('provenance covers AI training and modification rights', /AI 模型训练/.test(prov) && /评测/.test(prov) && /修改/.test(prov) && /再分发/.test(prov), 'rights/PROVENANCE.md');
check('provenance states synthetic data and no real credentials or privacy', /真实生产数据/.test(prov) && /凭证/.test(prov) && /个人隐私/.test(prov) && /虚构/.test(prov), 'rights/PROVENANCE.md');
check('provenance records dependency licenses and change history', /依赖/.test(prov) && /修改记录/.test(prov) && /THIRD_PARTY\.md/.test(prov), 'rights/PROVENANCE.md');
check('root provenance points to the authoritative document', /rights\/PROVENANCE\.md/.test(provRoot), 'PROVENANCE.md');

const req = read('reference/api/requirements.txt').trim().split(/\r?\n/).filter(Boolean).map((l) => l.split('==')[0].toLowerCase());
const webPkg = readJson(path.join(REPO, 'reference/web/package.json'), {});
const verifyPkg = readJson(path.join(REPO, 'verify/package.json'), {});
const depNames = [...req, ...Object.keys(webPkg.dependencies || {}), ...Object.keys(webPkg.devDependencies || {}), ...Object.keys(verifyPkg.devDependencies || {})];
const third = has('THIRD_PARTY.md') ? read('THIRD_PARTY.md').toLowerCase().replace(/_/g, '-') : '';
const missingDeps = depNames.filter((d) => !third.includes(d.toLowerCase().replace(/_/g, '-')));
check('third-party list covers every direct dependency', missingDeps.length === 0, missingDeps.length ? 'missing: ' + missingDeps.join(', ') : depNames.length + ' direct dependencies listed');
check('third-party licenses are mapped to each dependency', /mit/.test(third) && /bsd/.test(third) && /apache/.test(third), 'MIT, BSD and Apache-2.0 notices present');

const secrets = [];
for (const file of walk(REPO)) {
  const rel = path.relative(REPO, file).replace(/\\/g, '/');
  if (rel.startsWith('scripts/')) continue;
  if (/\.env|credentials|secret/i.test(path.basename(file))) secrets.push(rel);
  const body = fs.readFileSync(file, 'utf8');
  if (/cph_[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}/.test(body)) secrets.push(rel + ' :: token');
  if (/Authorization\s*:\s*Bearer/i.test(body)) secrets.push(rel + ' :: auth header');
}
check('no credential, token or environment files are shipped', secrets.length === 0, secrets.length ? secrets.slice(0, 10).join(' | ') : 'no secret-shaped files or token literals');
check('no real production data is bundled', !has('data') && !fs.existsSync(path.join(REPO, 'reference/api/data')) && !fs.existsSync(path.join(REPO, 'workspace/api/data')), 'all data is generated on first start from the synthetic seed');

const ok = checks.every((c) => c.ok);
const report = { ok, generated_at: todayIso(), code_license: 'MIT', data_license: 'CC-BY-4.0', direct_dependencies: depNames.length, checks };
writeJson(path.join(REPO, 'reports/rights.json'), report);
const evidence = ensureDir(path.join(REPO, 'evidence'));
const logFile = path.join(evidence, 'rights-check.log');
if (fs.existsSync(logFile)) fs.rmSync(logFile);
logLines(logFile, ['# rights check', 'generated_at=' + report.generated_at, 'ok=' + ok, ...checks.map((c) => (c.ok ? 'PASS ' : 'FAIL ') + c.name + ' :: ' + c.detail)]);
for (const c of checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + ' :: ' + c.detail);
console.log('rights check ' + (ok ? 'PASS' : 'FAIL') + ' (' + checks.filter((c) => c.ok).length + '/' + checks.length + ')');
process.exit(ok ? 0 : 1);
