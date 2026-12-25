/* FlakyLens core: pure Playwright JSON report parsing, flakiness scoring,
   root-cause heuristics, trends and Markdown export. No DOM access here,
   so this file is unit tested in Node and reused in the browser. */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FlakyLensCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CAUSES = [
    { id: 'strict-mode', label: 'Ambiguous selector (strict mode)', confidence: 'high',
      patterns: [/strict mode violation/i, /resolved to \d+ elements/i],
      fix: 'Scope the locator to a region you control, or add a data-testid. A locator matching several elements will keep flipping as the page changes.' },
    { id: 'timeout', label: 'Timeout / element never ready', confidence: 'high',
      patterns: [/timeout.*exceeded/i, /timed out/i, /waiting for (locator|selector)/i, /test timeout/i],
      fix: 'Wait on a user-visible state with expect(locator).toBeVisible() or waitForResponse, not a fixed sleep. Check whether CI workers exceed the core count.' },
    { id: 'network', label: 'Network / backend dependency', confidence: 'high',
      patterns: [/net::/i, /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND/i, /\b(502|503|504)\b/, /failed to fetch/i, /socket hang up/i],
      fix: 'Fake the edge: route-mock third-party calls, use a stable sandbox, or seed data through an API instead of the UI.' },
    { id: 'auth', label: 'Auth / session state', confidence: 'medium',
      patterns: [/\b401\b|\b403\b/, /unauthorized|forbidden/i, /storageState/i, /redirected to.*login/i, /session (expired|invalid)/i],
      fix: 'Give each worker its own user and a fresh storageState. A shared login is the classic parallel-run flake.' },
    { id: 'shared-state', label: 'Shared state / test pollution', confidence: 'medium',
      patterns: [/already exists/i, /duplicate|unique constraint/i, /conflict/i, /expected.*to be empty/i],
      fix: 'Create unique data per test (unique names, emails, ids) and never depend on another test having run first.' },
    { id: 'timing', label: 'Timing / race condition', confidence: 'medium',
      patterns: [/element is not stable/i, /intercepts pointer events/i, /detached from the DOM/i, /element was detached/i, /not attached/i],
      fix: 'Assert the end state with a retrying expect() instead of clicking through an animation or a re-render.' },
    { id: 'assertion', label: 'Assertion mismatch (possible real bug)', confidence: 'medium',
      patterns: [/expect\(.*\)\.to/i, /received:/i, /expected:/i, /toHaveText|toHaveURL|toBeVisible|toContainText/],
      fix: 'Read this one before calling it a flake. A clean assertion mismatch that comes and goes can be a real intermittent bug.' }
  ];

  function stripAnsi(s) {
    return String(s || '').replace(/\x1b\[[0-9;]*m/g, '');
  }

  function classifyError(message) {
    var text = stripAnsi(message);
    if (!text.trim()) return { id: 'unknown', label: 'No error text captured', confidence: 'low',
      fix: 'Re-run with traces on (trace: retain-on-failure) so the next failure carries evidence.' };
    for (var i = 0; i < CAUSES.length; i++) {
      for (var j = 0; j < CAUSES[i].patterns.length; j++) {
        if (CAUSES[i].patterns[j].test(text)) {
          return { id: CAUSES[i].id, label: CAUSES[i].label, confidence: CAUSES[i].confidence, fix: CAUSES[i].fix };
        }
      }
    }
    return { id: 'unknown', label: 'Unclassified error', confidence: 'low',
      fix: 'Open the trace for this failure. The error text does not match a known flake pattern.' };
  }

  function outcomeOf(test) {
    var s = test && test.status;
    if (s === 'flaky') return 'flaky';
    if (s === 'skipped') return 'skipped';
    if (s === 'expected') return 'pass';
    if (s === 'unexpected') return 'fail';
    var results = (test && test.results) || [];
    if (!results.length) return 'skipped';
    var last = results[results.length - 1];
    if (last.status === 'skipped') return 'skipped';
    var anyFail = results.some(function (r) { return r.status === 'failed' || r.status === 'timedOut' || r.status === 'interrupted'; });
    if (last.status === 'passed') return anyFail ? 'flaky' : 'pass';
    return 'fail';
  }

  function walkSuite(suite, fileHint, out) {
    if (!suite || typeof suite !== 'object') return;
    var file = suite.file || fileHint || '';
    (suite.specs || []).forEach(function (spec) {
      var specFile = spec.file || file;
      (spec.tests || []).forEach(function (test) {
        var results = test.results || [];
        var errors = [];
        var totalDuration = 0, retries = 0;
        results.forEach(function (r) {
          totalDuration += Number(r.duration) || 0;
          if ((Number(r.retry) || 0) > retries) retries = Number(r.retry) || 0;
          var errs = [];
          if (r.error) errs.push(r.error);
          if (Array.isArray(r.errors)) errs = errs.concat(r.errors);
          errs.forEach(function (e) {
            if (e && (e.message || e.stack)) errors.push({ message: stripAnsi(e.message || ''), stack: stripAnsi(e.stack || '') });
          });
        });
        out.push({
          title: spec.title || '(untitled test)',
          file: specFile,
          project: test.projectName || test.projectId || 'default',
          outcome: outcomeOf(test),
          durationMs: totalDuration,
          finalDurationMs: results.length ? (Number(results[results.length - 1].duration) || 0) : 0,
          retries: retries,
          errors: errors
        });
      });
    });
    (suite.suites || []).forEach(function (child) { walkSuite(child, file, out); });
  }

  /* Parse one Playwright JSON reporter file. Throws Error with a plain
     message on anything that is not that format. */
  function parseReport(text, label) {
    var raw = String(text == null ? '' : text).trim();
    if (!raw) throw new Error('That file is empty.');
    if (raw.charAt(0) === '<') {
      throw new Error('That looks like XML (JUnit), not Playwright JSON. FlakyLens v1 reads the JSON reporter only: reporter: [[\'json\', { outputFile: \'results.json\' }]]');
    }
    var data;
    try { data = JSON.parse(raw); }
    catch (e) { throw new Error('That file is not valid JSON (' + e.message + ').'); }
    if (Array.isArray(data)) {
      // A bundle of runs exported by FlakyLens itself, or an array of reports.
      return data.map(function (d, i) { return parseReportObject(d, (label || 'report') + ' #' + (i + 1)); });
    }
    return [parseReportObject(data, label)];
  }

  function parseReportObject(data, label) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.suites)) {
      throw new Error('That JSON has no "suites" array, so it is not Playwright JSON reporter output. Add reporter: [[\'json\', { outputFile: \'results.json\' }]] to your config and re-run.');
    }
    var tests = [];
    data.suites.forEach(function (s) { walkSuite(s, '', tests); });
    if (!tests.length) throw new Error('That report contains no tests. Check the run actually executed specs before exporting it.');
    var startedAt = (data.stats && data.stats.startTime) || null;
    return { label: label || 'run', startedAt: startedAt, tests: tests };
  }

  function percentile(sorted, p) {
    if (!sorted.length) return 0;
    var idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
    return sorted[Math.max(0, idx)];
  }

  /* Flakiness score, 0 to 100, deliberately checkable:
     instability = 100 * (1 - max(success, failure) / executed)
       so 5/5 pass = 0, 1 failure in 5 = 20, 3 passes in 5 = 40, 50/50 = 50.
     score = min(100, instability + 30 * flakyShare + 10 * min(retryRate, 1))
       where flakyShare is the share of executed runs Playwright itself
       labelled flaky (failed, then passed on retry). */
  function scoreOf(counts) {
    var executed = counts.pass + counts.fail + counts.flaky;
    if (!executed) return 0;
    var success = counts.pass + counts.flaky;
    var instability = 100 * (1 - Math.max(success, counts.fail) / executed);
    var flakyShare = counts.flaky / executed;
    var retryRate = Math.min(1, counts.retries / executed);
    return Math.round(Math.min(100, instability + 30 * flakyShare + 10 * retryRate));
  }

  function analyze(runs) {
    var byKey = {};
    var order = [];
    runs.forEach(function (run, runIdx) {
      run.tests.forEach(function (t) {
        var key = t.file + '|' + t.project + '|' + t.title;
        if (!byKey[key]) {
          byKey[key] = { key: key, title: t.title, file: t.file, project: t.project,
            counts: { pass: 0, fail: 0, flaky: 0, skipped: 0, retries: 0 },
            durations: [], history: [], errors: [] };
          order.push(key);
        }
        var agg = byKey[key];
        agg.counts[t.outcome] = (agg.counts[t.outcome] || 0) + 1;
        agg.counts.retries += t.retries || 0;
        if (t.outcome !== 'skipped') agg.durations.push(t.durationMs || 0);
        agg.history.push({ run: runIdx, label: run.label, outcome: t.outcome,
          durationMs: t.durationMs || 0, retries: t.retries || 0,
          error: t.errors && t.errors.length ? t.errors[0].message : '',
          stack: t.errors && t.errors.length ? t.errors[0].stack : '' });
        (t.errors || []).forEach(function (e) { agg.errors.push(e.message); });
      });
    });

    var tests = order.map(function (key) {
      var a = byKey[key];
      var c = a.counts;
      var executed = c.pass + c.fail + c.flaky;
      var classification;
      if (!executed) classification = 'skipped';
      else if (c.fail > 0 && (c.pass + c.flaky) > 0) classification = 'flaky';
      else if (c.flaky > 0) classification = 'flaky';
      else if (c.fail === executed) classification = 'real-failure';
      else classification = 'stable';
      var sorted = a.durations.slice().sort(function (x, y) { return x - y; });
      // Most frequent cause across this test's errors.
      var causeCounts = {}, bestCause = null;
      a.errors.forEach(function (msg) {
        var cause = classifyError(msg);
        causeCounts[cause.id] = (causeCounts[cause.id] || 0) + 1;
        if (!bestCause || causeCounts[cause.id] > causeCounts[bestCause.id]) bestCause = cause;
      });
      var score = scoreOf(c);
      return {
        key: a.key, title: a.title, file: a.file, project: a.project,
        counts: c, executed: executed,
        passRate: executed ? (c.pass + c.flaky) / executed : null,
        classification: classification, score: score,
        cause: bestCause,
        p50Ms: percentile(sorted, 50), p95Ms: percentile(sorted, 95),
        maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
        history: a.history,
        quarantine: classification === 'flaky' && executed >= 3 && score >= 30
      };
    });

    var trends = runs.map(function (run) {
      var c = { pass: 0, fail: 0, flaky: 0, skipped: 0 };
      run.tests.forEach(function (t) { c[t.outcome]++; });
      var executed = c.pass + c.fail + c.flaky;
      return { label: run.label, startedAt: run.startedAt || null, counts: c,
        total: run.tests.length,
        passRate: executed ? (c.pass + c.flaky) / executed : null };
    });

    var summary = {
      runs: runs.length, tests: tests.length,
      flaky: tests.filter(function (t) { return t.classification === 'flaky'; }).length,
      realFailures: tests.filter(function (t) { return t.classification === 'real-failure'; }).length,
      stable: tests.filter(function (t) { return t.classification === 'stable'; }).length,
      skipped: tests.filter(function (t) { return t.classification === 'skipped'; }).length,
      quarantine: tests.filter(function (t) { return t.quarantine; }).length
    };
    var allExecuted = 0, allSuccess = 0;
    trends.forEach(function (tr) {
      allExecuted += tr.counts.pass + tr.counts.fail + tr.counts.flaky;
      allSuccess += tr.counts.pass + tr.counts.flaky;
    });
    summary.overallPassRate = allExecuted ? allSuccess / allExecuted : null;
    summary.slowest = tests.slice().sort(function (a, b) { return b.p95Ms - a.p95Ms; }).slice(0, 10);
    tests.sort(function (a, b) { return b.score - a.score || b.p95Ms - a.p95Ms; });
    return { tests: tests, trends: trends, summary: summary };
  }

  function fmtMs(ms) {
    if (!ms) return '0ms';
    if (ms < 1000) return Math.round(ms) + 'ms';
    return (ms / 1000).toFixed(1) + 's';
  }

  function markdownReport(analysis, opts) {
    opts = opts || {};
    var s = analysis.summary;
    var lines = [];
    lines.push('# FlakyLens triage report');
    lines.push('');
    lines.push('- Runs analysed: ' + s.runs);
    lines.push('- Tests: ' + s.tests + ' (' + s.flaky + ' flaky, ' + s.realFailures + ' real failures, ' + s.stable + ' stable, ' + s.skipped + ' skipped)');
    lines.push('- Overall pass rate: ' + (s.overallPassRate == null ? 'n/a' : (s.overallPassRate * 100).toFixed(1) + '%'));
    lines.push('- Quarantine candidates: ' + s.quarantine);
    lines.push('');
    var flaky = analysis.tests.filter(function (t) { return t.classification === 'flaky'; });
    if (flaky.length) {
      lines.push('## Flaky tests, worst first');
      lines.push('');
      lines.push('| Score | Test | File | Pass rate | Likely cause | Action |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      flaky.forEach(function (t) {
        lines.push('| ' + t.score + ' | ' + t.title.replace(/\|/g, '\\|') + ' | ' + t.file +
          ' | ' + Math.round(t.passRate * 100) + '% of ' + t.executed +
          ' | ' + (t.cause ? t.cause.label : 'unknown') +
          ' | ' + (t.quarantine ? 'Quarantine, then fix' : 'Fix in place') + ' |');
      });
      lines.push('');
      flaky.forEach(function (t) {
        lines.push('### ' + t.title + ' (score ' + t.score + ')');
        if (t.cause) lines.push('- Likely cause: ' + t.cause.label + ' (' + t.cause.confidence + ' confidence). ' + t.cause.fix);
        var firstError = t.history.filter(function (h) { return h.error; })[0];
        if (firstError) {
          lines.push('- First error seen:');
          lines.push('```');
          lines.push(firstError.error.split('\n').slice(0, 6).join('\n'));
          if (opts.includeStacks && firstError.stack) lines.push(firstError.stack.split('\n').slice(0, 12).join('\n'));
          lines.push('```');
        }
        lines.push('');
      });
    }
    var real = analysis.tests.filter(function (t) { return t.classification === 'real-failure'; });
    if (real.length) {
      lines.push('## Real failures (fail every run, not flakes)');
      lines.push('');
      real.forEach(function (t) { lines.push('- ' + t.title + ' (' + t.file + ')' + (t.cause ? ': ' + t.cause.label : '')); });
      lines.push('');
    }
    lines.push('## Slowest tests (p95)');
    lines.push('');
    s.slowest.forEach(function (t) {
      lines.push('- ' + t.title + ': p50 ' + fmtMs(t.p50Ms) + ', p95 ' + fmtMs(t.p95Ms) + ', max ' + fmtMs(t.maxMs));
    });
    lines.push('');
    lines.push('Generated locally by FlakyLens. Stack traces ' + (opts.includeStacks ? 'included.' : 'omitted.'));
    return lines.join('\n');
  }

  /* Synthetic demo suite, generated to the real Playwright JSON schema.
     Designed counts across 5 runs: 12 tests = 6 stable, 4 flaky,
     1 real failure, 1 skipped. The smoke test asserts exactly that. */
  function sampleReports() {
    var defs = [
      { title: 'login with valid credentials lands on dashboard', file: 'tests/auth.spec.ts', base: 1800,
        outcomes: ['pass', 'pass', 'pass', 'pass', 'pass'] },
      { title: 'checkout with card payment completes order', file: 'tests/checkout.spec.ts', base: 4200,
        outcomes: ['pass', 'fail', 'pass', 'flaky', 'pass'],
        error: 'TimeoutError: locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for getByRole(\'button\', { name: \'Pay now\' })' },
      { title: 'search filters narrow results by category', file: 'tests/search.spec.ts', base: 950,
        outcomes: ['pass', 'pass', 'pass', 'pass', 'pass'] },
      { title: 'add to cart updates the basket count', file: 'tests/cart.spec.ts', base: 6100,
        outcomes: ['pass', 'pass', 'pass', 'pass', 'pass'] },
      { title: 'profile avatar upload shows the new image', file: 'tests/profile.spec.ts', base: 2600,
        outcomes: ['fail', 'pass', 'pass', 'fail', 'pass'],
        error: 'Error: locator.click: Error: strict mode violation: getByRole(\'button\', { name: \'Save\' }) resolved to 2 elements' },
      { title: 'password reset email link opens reset form', file: 'tests/auth.spec.ts', base: 3300,
        outcomes: ['flaky', 'pass', 'fail', 'pass', 'pass'],
        error: 'Error: page.goto: net::ERR_CONNECTION_RESET at https://staging.example.com/reset' },
      { title: 'admin dashboard shows revenue total', file: 'tests/admin.spec.ts', base: 2100,
        outcomes: ['fail', 'fail', 'fail', 'fail', 'fail'],
        error: 'Error: expect(locator).toHaveText(expected) failed\nExpected: "$12,400"\nReceived: "$0"' },
      { title: 'legacy report export downloads a CSV', file: 'tests/reports.spec.ts', base: 0,
        outcomes: ['skipped', 'skipped', 'skipped', 'skipped', 'skipped'] },
      { title: 'coupon code applies a discount', file: 'tests/checkout.spec.ts', base: 1500,
        outcomes: ['pass', 'pass', 'pass', 'pass', 'pass'] },
      { title: 'order history pagination loads page two', file: 'tests/orders.spec.ts', base: 2900,
        outcomes: ['pass', 'pass', 'fail', 'pass', 'flaky'],
        error: 'Error: locator.click: Element is not stable: <button class="next-page"> intercepts pointer events' },
      { title: 'signup validation rejects a weak password', file: 'tests/auth.spec.ts', base: 800,
        outcomes: ['pass', 'pass', 'pass', 'pass', 'pass'] },
      { title: 'settings save persists notification choices', file: 'tests/settings.spec.ts', base: 8400,
        outcomes: ['pass', 'pass', 'pass', 'pass', 'pass'] }
    ];
    var statusFor = { pass: 'expected', fail: 'unexpected', flaky: 'flaky', skipped: 'skipped' };
    var reports = [];
    for (var run = 0; run < 5; run++) {
      var byFile = {};
      defs.forEach(function (d, di) {
        var outcome = d.outcomes[run];
        var jitter = 1 + (((run * 7 + di * 13) % 5) - 2) * 0.12;
        var dur = Math.round(d.base * jitter);
        var results = [];
        if (outcome === 'skipped') {
          results.push({ workerIndex: 0, status: 'skipped', duration: 0, retry: 0, errors: [] });
        } else if (outcome === 'flaky') {
          results.push({ workerIndex: 0, status: 'failed', duration: dur, retry: 0,
            error: { message: d.error, stack: d.error + '\n    at ' + d.file + ':42' } });
          results.push({ workerIndex: 0, status: 'passed', duration: Math.round(dur * 0.8), retry: 1, errors: [] });
        } else if (outcome === 'fail') {
          results.push({ workerIndex: 0, status: 'failed', duration: dur, retry: 0,
            error: { message: d.error, stack: d.error + '\n    at ' + d.file + ':42' } });
          results.push({ workerIndex: 0, status: 'failed', duration: Math.round(dur * 0.9), retry: 1,
            error: { message: d.error, stack: d.error + '\n    at ' + d.file + ':42' } });
        } else {
          results.push({ workerIndex: 0, status: 'passed', duration: dur, retry: 0, errors: [] });
        }
        if (!byFile[d.file]) byFile[d.file] = [];
        byFile[d.file].push({
          title: d.title, file: d.file, ok: outcome !== 'fail',
          tests: [{ timeout: 30000, expectedStatus: 'passed', projectName: 'chromium',
            status: statusFor[outcome], results: results }]
        });
      });
      var suites = Object.keys(byFile).map(function (file) {
        return { title: file, file: file, specs: byFile[file] };
      });
      reports.push({
        config: { rootDir: '/demo', version: '1.49.0' },
        suites: suites,
        stats: { startTime: new Date(Date.UTC(2026, 11, 6 + run, 9, 0, 0)).toISOString(),
          duration: 42000, expected: 0, unexpected: 0, flaky: 0, skipped: 0 }
      });
    }
    return reports;
  }

  return {
    parseReport: parseReport,
    analyze: analyze,
    classifyError: classifyError,
    scoreOf: scoreOf,
    markdownReport: markdownReport,
    sampleReports: sampleReports,
    fmtMs: fmtMs,
    CAUSES: CAUSES
  };
});
