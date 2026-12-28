import fs from 'node:fs';
import path from 'node:path';
import { REPO, VERIFY, ensureDir, logLines, readJson, requirePython, runNode, tail, todayIso, writeJson } from './lib.mjs';

const python = requirePython();
const evidence = ensureDir(path.join(REPO, 'evidence'));
const reports = ensureDir(path.join(REPO, 'reports'));
const logFile = path.join(evidence, 'acceptance-check.log');
if (fs.existsSync(logFile)) fs.rmSync(logFile);
const runs = [
  { suite: 'api', log: path.join(evidence, 'verifier-reference-api.log'), json: path.join(reports, 'verifier-reference-api.json') },
  { suite: 'ui', log: path.join(evidence, 'verifier-reference-ui.log'), json: path.join(reports, 'verifier-reference-ui.json') },
];
const results = [];
for (const run of runs) {
  const args = ['run.mjs', '--suite', run.suite, '--target', '../reference', '--log', run.log, '--json', run.json, '--shots', path.join(evidence, 'screenshots')];
  const r = runNode(args, { cwd: VERIFY, env: { QINGLAN_PYTHON: python } });
  const j = readJson(run.json, null);
  const ok = r.status === 0 && !!j && j.exit_code === 0 && j.fail === 0 && j.tests === j.pass;
  results.push({ suite: run.suite, ok, exit_code: r.status, tests: j ? j.tests : null, pass: j ? j.pass : null, fail: j ? j.fail : null, log: path.relative(REPO, run.log).replace(/\\/g, '/'), json: path.relative(REPO, run.json).replace(/\\/g, '/'), tail: tail(r.stdout, 3) });
  logLines(logFile, [(ok ? 'PASS ' : 'FAIL ') + 'reference ' + run.suite + ' :: exit=' + r.status + ' tests=' + (j ? j.tests : 'n/a') + ' pass=' + (j ? j.pass : 'n/a') + ' fail=' + (j ? j.fail : 'n/a'), tail(r.stderr || r.stdout, 8)]);
  console.log(run.suite + ' reference: ' + (ok ? 'PASS' : 'FAIL') + ' tests=' + (j ? j.tests : 'n/a') + ' pass=' + (j ? j.pass : 'n/a') + ' fail=' + (j ? j.fail : 'n/a') + ' exit=' + r.status);
}
const ok = results.every((r) => r.ok);
const summary = results.reduce((acc, r) => ({ tests: acc.tests + (r.tests || 0), pass: acc.pass + (r.pass || 0), fail: acc.fail + (r.fail || 0) }), { tests: 0, pass: 0, fail: 0 });
const report = { ok, generated_at: todayIso(), target: 'reference', runs: results, summary };
writeJson(path.join(reports, 'acceptance.json'), report);
logLines(logFile, ['ok=' + ok, 'summary=' + JSON.stringify(summary)]);
console.log('acceptance check ' + (ok ? 'PASS' : 'FAIL') + ' ' + JSON.stringify(summary));
process.exit(ok ? 0 : 1);
