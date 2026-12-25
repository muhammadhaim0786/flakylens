# FlakyLens

Find your flaky Playwright tests across runs, in your browser, in ten seconds.

One Playwright run tells you what failed. It never tells you what flakes, because the HTML report overwrites its own history every run. FlakyLens takes the stock JSON reports you already produce, from several runs at once, and gives you:

- **Flaky tests ranked** by a checkable 0 to 100 flakiness score
- **A likely cause per flake** (timeout, ambiguous selector, network, auth, shared state, timing, assertion) with a confidence label and a concrete fix
- **Real failures separated from flakes**, so a test that fails every run never hides in the noise
- **Quarantine candidates** flagged when a test is flaky enough, often enough
- **Pass-rate trend per run** and the **slowest tests by p95**
- **A Markdown triage report** you can paste into a GitHub issue, stack traces stripped by default

No install, no signup, no config change, no API key. Files are parsed in the page and never leave your machine, which matters because Playwright reports can contain internal URLs. Run history you keep lives in your browser's localStorage (last 20 runs).

## Why this exists

Flaky tests are getting worse, not better. Bitrise analysed over 10 million builds and found the share of teams hit by flakiness grew from 10% in 2022 to 26% in 2025. Atlassian attributes up to 21% of Jira Frontend master build failures to flakes and estimates over 150,000 developer hours a year lost to flaky reruns on the Jira backend alone. The usual response, re-run until green, trains the team to ignore red builds, which is exactly how a real regression slips through.

The tools that exist ask for something first: a pip install and a terminal, a reporter wired into your config plus a hosted account, an LLM key, or re-running your suite N times. FlakyLens asks for the JSON files you already have.

## Quick start

1. Add the JSON reporter to `playwright.config.ts` if you do not have it yet:

   ```ts
   reporter: [['json', { outputFile: 'results.json' }]]
   ```

2. Keep one `results.json` per run (CI artifacts work fine). Three runs minimum, five or more is better. Retries help: a test Playwright itself labels flaky is the strongest signal there is.
3. Open `index.html` in a browser (double-click works, or `python3 -m http.server`), drop the files in, read the ranking.

No reports handy? Press **Load demo data**: a synthetic 5-run suite with 4 designed flakes, 1 real failure and 1 skipped test, so you can see the full report immediately. The same data is in `sample-data.json`.

## The score, so you can check it

Per test, across all loaded runs:

```
instability = 100 * (1 - max(success, failure) / executed)
score = min(100, instability + 30 * flakyShare + 10 * min(retryRate, 1))
```

- 5/5 passes scores 0. One failure in 5 scores 20. Three passes in 5 scores 40. A 50/50 test scores 50.
- `flakyShare` is the share of runs Playwright itself labelled flaky (failed, then passed on retry). That is hard evidence, so it adds up to 30.
- Retries add up to 10, because a test that needs retries is costing CI time even when it ends green.

Classification: **flaky** means mixed pass/fail across runs or any flaky label; **real failure** means it failed every executed run; **stable** means it passed every run; **skipped** means it never executed. A flaky test with score 30+ over 3+ runs is flagged a **quarantine candidate**: quarantine it, then fix it, in that order.

Causes are rule-based heuristics over the error text, first match wins, always shown with a confidence label. They are a starting point for triage, never proof. Read the trace before you quarantine.

## What it reads

Native Playwright JSON reporter output: `suites` (nested suites included), `specs`, `tests` keyed by file, project and title, `results` with status, duration, retry and error text. ANSI colour codes in error messages are stripped. JUnit XML, malformed JSON and reports with no tests are rejected with a plain explanation instead of a silent empty screen.

Out of scope for v1: JUnit parsing, CI integration, hosted sharing, AI root-cause. Local analysis only, by design.

## Development

No build step and no dependencies. `core.js` is pure logic (parsing, scoring, heuristics, export) shared by the page and the tests; `app.js` is only wiring and rendering.

```bash
node smoke-test.js            # 42 checks: hand-computed scores, one fixture per cause,
                              # designed demo counts, failure cases, Markdown export
node tools/dom-smoke-test.js  # 14 checks: demo flow, filter, failure path, clear
```

See `TEST_PLAN.md` for the full plan and acceptance criteria.

## License

MIT. Built by Muhammad Haim, a senior QA engineer who got tired of re-running pipelines until they turned green.
