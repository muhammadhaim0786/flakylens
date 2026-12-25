/* FlakyLens core smoke test. Run: node smoke-test.js
   Exits non-zero on any failure. */
'use strict';
var C = require('./core.js');

var passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}
function throwsWith(name, fn, needle) {
  try { fn(); check(name, false, 'did not throw'); }
  catch (e) { check(name, e.message.indexOf(needle) !== -1, e.message); }
}

/* Hand-computed scores: instability = 100 * (1 - max share). */
check('score 5/5 pass = 0', C.scoreOf({ pass: 5, fail: 0, flaky: 0, retries: 0 }) === 0);
check('score 1 failure in 5 = 20', C.scoreOf({ pass: 4, fail: 1, flaky: 0, retries: 0 }) === 20);
check('score 3 passes in 5 = 40', C.scoreOf({ pass: 3, fail: 2, flaky: 0, retries: 0 }) === 40);
check('score 50/50 = 50', C.scoreOf({ pass: 5, fail: 5, flaky: 0, retries: 0 }) === 50);
check('score all flaky-labelled = 40', C.scoreOf({ pass: 0, fail: 0, flaky: 5, retries: 5 }) === 40);
check('score skipped-only = 0', C.scoreOf({ pass: 0, fail: 0, flaky: 0, retries: 0 }) === 0);

/* One fixture per cause heuristic. */
check('cause: strict mode', C.classifyError("strict mode violation: getByRole('button') resolved to 2 elements").id === 'strict-mode');
check('cause: timeout', C.classifyError('TimeoutError: locator.click: Timeout 30000ms exceeded').id === 'timeout');
check('cause: network', C.classifyError('page.goto: net::ERR_CONNECTION_RESET').id === 'network');
check('cause: auth', C.classifyError('expected dashboard, got 401 Unauthorized').id === 'auth');
check('cause: shared state', C.classifyError('Error: user with this email already exists').id === 'shared-state');
check('cause: timing', C.classifyError('Element is not stable: intercepts pointer events').id === 'timing');
check('cause: assertion', C.classifyError('expect(locator).toHaveText(expected) failed\nReceived: "$0"').id === 'assertion');
check('cause: empty error is unknown, not a crash', C.classifyError('').id === 'unknown');
check('cause: ANSI codes stripped', C.classifyError('\x1b[31mTimeout 30000ms exceeded\x1b[39m').id === 'timeout');

/* Demo suite: designed counts must match exactly. */
var reports = C.sampleReports();
check('demo has 5 runs', reports.length === 5);
var runs = reports.map(function (r, i) { return C.parseReport(JSON.stringify(r), 'demo ' + (i + 1))[0]; });
check('each demo run parses 12 tests', runs.every(function (r) { return r.tests.length === 12; }));
var a = C.analyze(runs);
check('demo: 12 distinct tests', a.summary.tests === 12, JSON.stringify(a.summary));
check('demo: 4 flaky', a.summary.flaky === 4);
check('demo: 1 real failure', a.summary.realFailures === 1);
check('demo: 6 stable', a.summary.stable === 6);
check('demo: 1 skipped', a.summary.skipped === 1);
check('demo: quarantine candidates flagged', a.summary.quarantine >= 1, String(a.summary.quarantine));
check('demo: trends cover 5 runs', a.trends.length === 5);
check('demo: every pass rate within 0..1', a.trends.every(function (t) { return t.passRate >= 0 && t.passRate <= 1; }));
var checkout = a.tests.filter(function (t) { return t.title.indexOf('checkout with card') === 0; })[0];
check('checkout test is flaky with timeout cause',
  checkout.classification === 'flaky' && checkout.cause.id === 'timeout',
  checkout.classification + '/' + (checkout.cause && checkout.cause.id));
var admin = a.tests.filter(function (t) { return t.title.indexOf('admin dashboard') === 0; })[0];
check('admin test is a real failure, not flaky', admin.classification === 'real-failure');
check('slowest test is settings save (8.4s base)',
  a.summary.slowest[0].title.indexOf('settings save') === 0, a.summary.slowest[0].title);
check('tests sorted by score descending',
  a.tests.every(function (t, i) { return i === 0 || a.tests[i - 1].score >= t.score; }));

/* Nested suites and multi-project keys. */
var nested = { suites: [{ title: 'outer', file: 'a.spec.ts', specs: [], suites: [
  { title: 'inner', specs: [{ title: 'deep test', file: 'a.spec.ts', tests: [
    { projectName: 'chromium', status: 'expected', results: [{ status: 'passed', duration: 100, retry: 0 }] },
    { projectName: 'firefox', status: 'unexpected', results: [{ status: 'failed', duration: 200, retry: 0, error: { message: 'boom' } }] }
  ] }] }
] }] };
var nestedRun = C.parseReport(JSON.stringify(nested), 'nested')[0];
check('nested suites walked, projects split', nestedRun.tests.length === 2);
check('same title in two projects stays two tests', C.analyze([nestedRun]).summary.tests === 2);

/* Array bundle (the downloadable sample format) parses as many runs. */
check('array of reports parses as 5 runs', C.parseReport(JSON.stringify(reports), 'bundle').length === 5);

/* Failure cases: clear messages, never a crash or a silent empty result. */
throwsWith('empty file rejected', function () { C.parseReport('   ', 'x'); }, 'empty');
throwsWith('JUnit XML rejected with reporter hint', function () {
  C.parseReport('<?xml version="1.0"?><testsuites></testsuites>', 'x');
}, 'JSON reporter');
throwsWith('malformed JSON rejected', function () { C.parseReport('{not json', 'x'); }, 'not valid JSON');
throwsWith('JSON without suites rejected', function () { C.parseReport('{"hello":1}', 'x'); }, 'suites');
throwsWith('report with zero tests rejected', function () {
  C.parseReport('{"suites":[{"title":"empty","specs":[]}]}', 'x');
}, 'no tests');

/* Markdown export: names the top flake, strips stacks by default. */
var md = C.markdownReport(a, {});
check('markdown names flaky section', md.indexOf('## Flaky tests') !== -1);
check('markdown includes a flaky title', md.indexOf('checkout with card payment') !== -1);
check('markdown omits stack traces by default', md.indexOf('at tests/') === -1);
check('markdown includes stacks when asked',
  C.markdownReport(a, { includeStacks: true }).indexOf('at tests/') !== -1);
check('markdown has no em dashes', md.indexOf('—') === -1);

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
