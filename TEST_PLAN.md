# FlakyLens test plan

## Scope
Parser, scorer, cause heuristics, classification, trends, Markdown export,
and the page flow (demo, filter, failure path, clear, localStorage history).
Out of scope: JUnit XML, CI integration, hosted sharing, AI root-cause.

## Automated checks
Run both before any release. Both exit non-zero on failure.

```bash
node smoke-test.js            # core logic, 42 checks
node tools/dom-smoke-test.js  # app.js against a DOM stub, 14 checks
```

### Core (`smoke-test.js`)
- Scorer, hand-computed: 5/5 pass = 0, 1 failure in 5 = 20, 3 passes in 5
  = 40, 50/50 = 50, all flaky-labelled with retries = 40, skipped-only = 0.
- Heuristics: one fixture error message per cause (strict mode, timeout,
  network, auth, shared state, timing, assertion), empty error and
  ANSI-coloured error handled.
- Demo suite acceptance: 5 runs, 12 tests, exactly 4 flaky, 1 real
  failure, 6 stable, 1 skipped, quarantine candidates flagged, checkout
  flake carries the timeout cause, admin failure is not called flaky,
  slowest test is the designed 8.4s one, table sorted by score.
- Parser structure: nested suites walked, same title in two projects
  stays two tests, an array bundle of reports parses as many runs.
- Failure cases, each with a clear message: empty file, JUnit XML
  (points at the JSON reporter), malformed JSON, JSON without `suites`,
  a report with zero tests.
- Markdown export: flaky section present, top flakes named, stack traces
  omitted by default and included only on request, no em dashes.

### Page flow (`tools/dom-smoke-test.js`)
- Demo button drives the full flow: status line, dashboard, stat cards,
  trend chart, table with quarantine pill, slowest list, history
  persisted to localStorage.
- Classification filter narrows the table to the real failure only.
- Failure path: pasting JUnit XML explains the JSON reporter, applies
  error styling, and keeps the previous analysis on screen.
- Clear hides the dashboard and removes stored history.

## Manual checks before release
- Open `index.html` from `file://` and from `python3 -m http.server`;
  load demo, drop a real `results.json`, confirm no console errors.
- README quick-start followed literally on a fresh Playwright project.
- Mobile width: table scrolls, cards stack, drop zone tappable.

## Acceptance
All automated checks pass, demo counts match the designed numbers above,
and a malformed file never produces a silent empty screen.
