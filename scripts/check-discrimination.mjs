import fs from 'node:fs';
import path from 'node:path';
import { REPO, VERIFY, ensureDir, logLines, readJson, requirePython, runNode, tail, todayIso, writeJson } from './lib.mjs';

const python = requirePython();
const evidence = ensureDir(path.join(REPO, 'evidence'));
const reports = ensureDir(path.join(REPO, 'reports'));
const logFile = path.join(evidence, 'discrimination-check.log');
if (fs.existsSync(logFile)) fs.rmSync(logFile);

const mr = runNode(['mutants/run.mjs'], { cwd: VERIFY, env: { QINGLAN_PYTHON: python } });
const mutantSummaryFile = path.join(VERIFY, 'evidence', 'mutants', 'summary.json');
const mutantSummary = readJson(mutantSummaryFile, null);
const mutantsOk = mr.status === 0 && !!mutantSummary && mutantSummary.all_detected === true && mutantSummary.detected === mutantSummary.total;
logLines(logFile, [(mutantsOk ? 'PASS ' : 'FAIL ') + 'mutants :: exit=' + mr.status + ' detected=' + (mutantSummary ? mutantSummary.detected + '/' + mutantSummary.total : 'n/a'), tail(mr.stdout || mr.stderr, 12)]);
console.log('mutants: ' + (mutantsOk ? 'PASS' : 'FAIL') + ' ' + (mutantSummary ? mutantSummary.detected + '/' + mutantSummary.total : 'n/a'));

const altLog = path.join(evidence, 'verifier-alt-api.log');
const altJson = path.join(reports, 'verifier-alt-api.json');
const ar = runNode(['run.mjs', '--suite', 'api', '--target', '../alt-app', '--log', altLog, '--json', altJson], { cwd: VERIFY, env: { QINGLAN_PYTHON: python } });
const alt = readJson(altJson, null);
const altOk = ar.status === 0 && !!alt && alt.exit_code === 0 && alt.fail === 0 && alt.tests === alt.pass;
logLines(logFile, [(altOk ? 'PASS ' : 'FAIL ') + 'alt-app api :: exit=' + ar.status + ' tests=' + (alt ? alt.tests : 'n/a') + ' pass=' + (alt ? alt.pass : 'n/a') + ' fail=' + (alt ? alt.fail : 'n/a'), tail(ar.stdout || ar.stderr, 6)]);
console.log('alt-app api: ' + (altOk ? 'PASS' : 'FAIL') + ' tests=' + (alt ? alt.tests : 'n/a') + ' pass=' + (alt ? alt.pass : 'n/a') + ' fail=' + (alt ? alt.fail : 'n/a') + ' exit=' + ar.status);

const ok = mutantsOk && altOk;
const report = {
  ok, generated_at: todayIso(),
  mutants: { ok: mutantsOk, exit_code: mr.status, summary_file: path.relative(REPO, mutantSummaryFile).replace(/\\/g, '/'), summary: mutantSummary },
  alt: { ok: altOk, exit_code: ar.status, target: 'alt-app', log: path.relative(REPO, altLog).replace(/\\/g, '/'), json: path.relative(REPO, altJson).replace(/\\/g, '/'), tests: alt ? alt.tests : null, pass: alt ? alt.pass : null, fail: alt ? alt.fail : null },
};
writeJson(path.join(reports, 'discrimination.json'), report);
logLines(logFile, ['ok=' + ok]);
console.log('discrimination check ' + (ok ? 'PASS' : 'FAIL'));
process.exit(ok ? 0 : 1);
