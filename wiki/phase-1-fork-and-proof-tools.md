Started: 2026-12-19T07:36Z
# Phase 1: Fork and proof tools

Scope: [PLAN.md Phase 1](../PLAN.md#phase-1--fork-and-proof-tools-sat-19), in two parts: [1a, the fork](../PLAN.md#1a-the-fork-jaisheesh-2006dayjs-nightshift-doing-now) and [1b, the proof tools](../PLAN.md#1b-proof-tools-srctools-each-with-unit-tests). Start time is the fork's SonarQube import (PLAN.md 1a).

## Decisions

- 2026-12-19. **The red DST test was a real dayjs bug, fixed in code, not in the environment.** `d.tz()` guessed the offset from today's date, so ambiguous fall-back times flipped with the season.
  Fix: guess from the offset a day earlier, in the fork's `src/plugin/timezone/index.js`, plus a regression test. Rejected: blaming Node/ICU (PLAN.md's first guess), skipping or deleting the test.
  Result: PR #1 (`ci/sonarqube` → fork `dev`, commit `806221f`) passed CI and the SonarQube gate, 100% coverage on new code.

- 2026-12-19. **SonarQube judges each agent test before the Examiner does; `check_test` only checks expected values** (planned by Claude Code; tested on fork PRs #3 and #4).
  Why: an assertion check in `check_test` kept SonarQube from ever rejecting a test. Rejected: only removing the check, since such a test would never get a PR. Files: `PLAN.md`.
  Result: the gate alone wasn't enough (PR #4's S2699 Blocker passed the gate); the judge is now `sonar_gate`, see its entry below.

- 2026-12-19. **1b tools hard-code dayjs** in one file, `src/tools/dayjs.js` (user's choice). Rejected: a config object for any repo. Files: `src/tools/dayjs.js`.
- 2026-12-19. **Reproducing tests are CommonJS `node:test` + `node:assert` files** (user's choice), saved as `proofs/<issue>.test.cjs`. Why: built in, works on every dayjs version. Rejected: Jest per run. Phase 3 wraps them for the fork PR.
- 2026-12-19. **`run_repro` runs a harness child process** (`src/tools/repro_harness.js`): env holds only `NODE_PATH` (+ `SystemRoot`), sets `process.env.TZ` first, wraps `node:assert` to record expected values, runs `node:test` `run({ isolation: 'none' })`. `error.cause.code === 'ERR_ASSERTION'` separates assertions from crashes; crash wins over assertion. Outcome rules live in `run_repro.js` so they count toward coverage. Files: `src/tools/run_repro.js`, `repro_harness.js`.
- 2026-12-19. **npm runs as `node npm-cli.js`** via `execFile`, never `npm.cmd` (Node won't start `.cmd` without a shell). Version strings must be strict `x.y.z`, which also blocks argument injection. Files: `src/tools/install_version.js`.
- 2026-12-19. **Added `verdict.js` and `npm run record`** (not in PLAN.md's list): one tested home for the verdict rules, reused by `prove` and Phase 2's Examiner; `record` makes the hand run repeatable. Data: ledger `runs/ledger/<issue>.json`, log `runs/<nightId>.log`, downloads `.cache/` (gitignored). Files: `src/tools/verdict.js`, `src/cli/`.
- 2026-12-19. **Hand run #929 done:** `record` gave `still_broken (fails_today)` on 1.8.28 and 1.11.23, TZ Europe/London offset 0, and `prove -- 929` printed MATCH, which agrees with `eval/dev.json`.
- 2026-12-19. **The fork's scan runs when tests fail:** `if: ${{ !cancelled() && inputs.sonar }}` in `lint-test.yml`, fork PR #2, merged into `dev`. Proved by fork PR #3 (failing assertion): CI red, gate computed and OK.
- 2026-12-19. **`sonar_gate` passes only with gate OK and zero new open issues** (planned by Claude Code). Why: fork PR #4 (a test with no assertion) got S2699 at Blocker, yet the gate passed, because the maintainability rating is a debt ratio over source lines and test files add none. Rejected: the "Sonar way for agentic AI" gate (counts issues, but not in our org and needs the organisers' yes). Files: `PLAN.md` Phase 3.
- 2026-12-19. **Proofs are screened before they run (review fix 1).** `checkProofSource` (in `check_test.js`) allows only `require` of node:test, node:assert(/strict), dayjs and dayjs plugins, bans `process`, `globalThis`, `eval`, `module` and similar in code, bans `import`, and bans the result marker. A comment- and string-aware lexer means the `process.env.TZ` comment in `proofs/929.test.cjs` passes. `record` and `prove` run it first (`unsafe_proof:<reasons>`, exit 2), and `run_repro` gives `crashed result_tampered` for more than one marker line. Why: a test could print its own marker and turn assert.equal(1, 2) into "passed" (a false already_fixed), or read `.env`. Rejected: trusting only the last marker line. Files: `src/tools/check_test.js`, `run_repro.js`, `src/cli/record.js`, `prove.js`.
  Known gap: it is a screen, not a sandbox. `(() => {}).constructor('return pro' + 'cess')()` and `arguments[1]` (CommonJS's `require`) both pass, and so a test could also replace `process.stdout.write` to hide the harness line. Real isolation (the test in a process that can't write the result) is still to do.
- 2026-12-19. **still_broken needs the test not to pass on the reported version (review fix 2).** New `decideVerdict` rule: latest failed_assertion and reported passed → unsettled, `passes_on_reported`. Why: a test that asserts the buggy output quoted in the issue passes `check_test`, then reads as still broken once dayjs is fixed. A crashed or missing reported run keeps the old result. Rejected: making `check_test` guess which quoted value is the buggy one. Files: `src/tools/verdict.js`, `PLAN.md`.
- 2026-12-19. **Coverage now measures `check_test.js`.** Node's default coverage exclude treats `*_test.js` as a test file, so `check_test.js` was never in `lcov.info`, and SonarQube would have counted it as uncovered. The `coverage` script now passes `--test-coverage-exclude="test/**"`, which measures more of `src/`, not less. Files: `package.json`.
- 2026-12-19. **Phase 1 wrapped.** `npm run verify`: 945 of 945 tests, coverage on `src/` 98.31% lines, 94.38% branches, 100% functions; `prove -- 929` MATCH. `still-broken` PR #1 (after `ab552d5`): gate OK, 0 new open issues (the 3 fixture Blockers closed, see Surprises), 97.1% coverage on new code, 0 hotspots. Still open: the `checkProofSource` gap above (real isolation, Phase 2). Session `sess_420b0f4859931bbc`.

## Test disputes

- 2026-12-19. CLI tests (subagent #6) got the `prove` run-line spacing wrong (the contract template has two spaces after the padded version), and their `setup()` didn't record calls to overridden tools. A new subagent (#7) fixed the tests from the contract. The code was not changed.
- 2026-12-19. A `verdict` test caught a real bug: a `reported: undefined` default was silently treated as null. Fixed in the code.
- 2026-12-19. Review fixes: new subagents (#8 for check_test/verdict, #9 for run_repro/record/prove) updated the tests from the new contracts. While #8 was working, I sharpened one line of the `checkProofSource` contract (the rule for a '/' after ')' or '}' that may be a division). There were no disputes: all 945 tests passed against the code first time.

## Surprises and dead ends

- `npx` hits the same PowerShell 5.1 `AuthorizationManager` block as `npm`; use `npm.cmd run ...`.
- Fixtures can't live under a `node_modules/` path (gitignored); the `run_repro` tests copy fake dayjs folders into a temp `node_modules` at test time.

- The fork's CI skipped the SonarQube scan when `npm test` failed, so a still-broken test got no gate result (fixed, see Decisions). Jest there is 22, so `test.failing` isn't available.
- Surprise: the Sonar way gate passes a test file with a Blocker issue (S2699). Read the PR's issues, not only the gate.
- 2026-12-19. Same thing on this repo's PR #1: the gate was OK, but SonarQube judged the deliberately broken `run_repro` fixtures under `test/` as real tests (S2187 on `no_tests`/`top_level_throw`, S2699 on `mixed_error`). **Fix:** those three are now generated in the test's temp folder via `goSource()`, which reuses `go()`. Rejected: exclusions, NOSONAR, a dummy assert. Done by a new test subagent (#10). Files: `test/tools/run_repro.test.js`.

- Windows trap: dayjs's `lint` script and its pre-commit hook fail under cmd.exe (`'.' is not recognized`). Commit with `npm_config_script_shell` set to Git Bash's `bash.exe`.
- GitHub's new-PR page on the fork defaults the base to `iamkun/dayjs`. Always set the base to `Jaisheesh-2006/dayjs-nightshift:dev` before creating the PR.
