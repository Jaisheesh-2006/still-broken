# Still Broken? — build plan, phase by phase

What the project is, the rules and the gotchas are in `AGENTS.md`. This file only splits the work into phases. Each phase lists what to build, the design details it needs, and what counts as done.

**Every phase ends the same way:** Tirion builds on the phase branch (`phase-<n>-<name>`, see AGENTS.md). You tell it "wrap this phase", and it verifies, updates the wiki and gives you a PR description. Then you export the phase's sessions to `docs/tirion-sessions/`, commit and push the branch, open a PR into `main`, and merge only after CI and the SonarQube gate pass on it.

**How each phase runs:** Tirion builds the phase; tests always come from an independent Tirion subagent (black-box; see AGENTS.md). Claude Code reviews when you ask, and Tirion fixes what the review finds. While building, use Tirion's `/review`, symbol navigation, the `sonarqube` skill and, for parts in separate files, Orchestrate mode, so the session exports show them.

| Phase | Day | Goal | Status |
|---|---|---|---|
| 0. Start | Fri 18 – Sat 19 | Skeleton, CI and SonarQube for `still-broken` | **Done** |
| 1. Fork and proof tools | Sat 19 | A green fork, plus the tools that prove a verdict | **Done** (1a and 1b) |
| 2. Pipeline | Sun 20 | Omega runs the agents per issue and survives restarts | |
| 3. SonarQube, fixes and report | Mon 21 | Every test and fix is gated; the morning report; first 6-hour night | |
| 4. Harden | Tue 22 | Fix what the night exposed; backup 6-hour night | |
| 5. Ship | Wed 23 | Video, posts, submission by 20:00 IST | |

**Cut line:** if Phase 2 isn't working end to end by Sun 20 evening, drop the Fixer and the commit-level bisect. Version-level verdicts with tests and SonarQube are still a complete project.

---

## Phase 0 — Start (done)

- Node 24 skeleton:
  - `node:test` with lcov coverage
  - ESLint
  - Omega 1.5.0 pinned
  - the SonarQube Cloud scan in GitHub Actions
  - `.env.example`, MIT licence, README stub
  - the wiki
- Answer key for 30 hand-checked issues in `eval/`.
- Windows crash-recovery spike passed (18 Dec): Omega was killed mid-Tirion and resumed from its checkpoint. Finished steps were not repeated, and the interrupted step reran.
- Decisions: `wiki/phase-0-start.md`.

---

## Phase 1 — Fork and proof tools (Sat 19)

### 1a. The fork: `Jaisheesh-2006/dayjs-nightshift` (done)
SonarQube project key: `Jaisheesh-2006_dayjs-nightshift`. Local clone: `C:\Users\Balagowni Jaisheesh\Desktop\Projects\dayjs-nightshift`.

- [x] Enable Actions; disable the Release workflow; import into SonarQube, with `dev` as the main branch.
- [x] Add `SONAR_TOKEN`; turn off Automatic analysis. Both are proved by the CI scan succeeding on PR #1.
- [x] Clone with `core.autocrlf=false`; run `npm ci`; create the branch `ci/sonarqube`.
- [x] Tirion: added the SonarQube scan to `check.yml`/`lint-test.yml`, pinned Node 24 for `dev`, fixed the red test.
- [x] Reviewed. PR #1 (`806221f`) passed CI and the SonarQube gate (100% coverage on new code) and was merged into `dev` on 19 Dec.
- [x] Fork session exported (`docs/tirion-sessions/fork-sess_c733d9dd0f105367.html`); wiki updated.

**What the red test turned out to be:** a real dayjs bug, not the environment.
- `d.tz()` guessed the offset from *today's* date, so ambiguous fall-back times flipped with the season.
- It went red after the US clock change on 1 Nov 2026; upstream CI has been red since 6 Nov.
- Fixed in `src/plugin/timezone/index.js` (guess from the offset a day earlier), with a regression test.

**Design notes:**
- All agent PRs go into the fork's `dev`. The old `main` isn't used.
- **The PR base trap:** GitHub's new-PR page on the fork defaults the base to `iamkun/dayjs`. Always set it to `Jaisheesh-2006/dayjs-nightshift:dev`. `open_pr` must name the repo explicitly.
- **The Windows lint trap:** dayjs's lint script and its pre-commit hook fail in cmd.exe (`'.' is not recognized`). Commit with `$env:npm_config_script_shell = "C:\Program Files\Git\bin\bash.exe"`. `npx eslint src/* test/* build/*` runs the same check.
- Never push to `master`: `release.yml` runs semantic-release on it.
- `test-tz` calls Windows' `date` command, which waits for input. Run `npx cross-env TZ=<zone> jest` instead.
- The plugin tests already fail in America/Whitehorse before any change of ours; CI never runs them in that zone.

### 1b. Proof tools (`src/tools/`, each with unit tests) (done)

**The blind holdout (done 19 Dec, by Claude Code):**
- `eval/dev.json`: 15 issues to build and tune with (6 still broken, 4 already fixed, 2 duplicate, 3 could not reproduce).
- `eval/holdout.json`: 15 issues used for nothing but final scoring (5, 5, 2, 3).
- Build sessions read only `dev.json` (see AGENTS.md). `key.json` and `answer-key.md` hold all 30 and are not read either.
- Why: "13 of 15 on issues never used while building" answers the judges' question "did you tune to your test set?". In the README, say "never used for tuning", not "never seen": Phase 0 sessions saw `key.json`.

| Tool | What it does |
|---|---|
| `fetch_issues` | Downloads open issues from iamkun/dayjs once, with the token, and caches them so a restart doesn't refetch |
| `pick_candidates` | Keeps bug reports with a code sample and an expected result; drops feature requests and issues with a linked fix PR |
| `install_version` | Installs one dayjs version into its own cached folder |
| `run_repro` | Runs one test on one version, with the timezone set inside node, and returns `passed`, `failed_assertion` or `crashed` |
| `check_test` | Rejects a test whose expected values are not taken from the issue. Missing assertions and skipped tests are left to SonarQube (Phase 3) |
| `ledger` | One record per issue, keyed by issue number: verdict, proof files, versions, commit, gate result, cost |
| `log` | One readable, timestamped line per step in `runs/` |
| `npm run prove -- <issue>` | For judges: re-runs an issue's saved test on the reported version and on today's, and prints the verdict in under a minute. No model, no keys; the only network use is installing those dayjs versions from npm. Reuses `install_version` and `run_repro` |

**Verdict rules (code decides):**
- **Still broken:** the test fails on an assertion on today's code, and does not pass on the reported version. A crash, import error or syntax error doesn't count.
- **Already fixed:** the test fails on an assertion on the reported version, passes today, and a fixing version is found.
- **Duplicate:** the same fixing commit, or the same failing line.
- **Could not reproduce:** two attempts failed, or the Sceptic vetoed both.

**Checked early on the fork (done 19 Dec):**
- The scan now runs when `npm test` fails (`if: ${{ !cancelled() && inputs.sonar }}` in `lint-test.yml`, fork PR #2, merged).
- Fork PR #3, a test with a failing assertion: CI red, gate computed and passed. A still-broken test gets a gate result.
- Fork PR #4, a test with no assertion: SonarQube raised S2699 (Blocker), **but the gate passed**. The maintainability rating is a ratio of problems to source lines, and test files have no source lines here. So the gate alone doesn't reject a weak test; `sonar_gate` also counts new issues (Phase 3).

**Done when:**
- One `eval/dev.json` issue, taken through the tools by hand, gets the verdict recorded for it.
- `npm run prove -- <that issue>` prints the same verdict.
- The `still-broken` gate is green with real coverage on `src/`.

---

## Phase 2 — Pipeline (Sun 20)

### Roles

| Agent | Kind | Job |
|---|---|---|
| Scout | Code | Picks the next candidate and prepares its data |
| Reproducer | Tirion | Writes one test that reproduces the reported behaviour |
| Examiner | Code | Runs the test on the reported and today's versions, finds the fix, checks duplicates, decides the verdict |
| Sceptic | Tirion, other model, read-only | Sees only the issue and the test, never the Reproducer's reasoning, and can veto |
| Clerk | Code | Writes the ledger and the log (opens PRs from Phase 3) |

### Flow for one issue
```
Scout ─► Reproducer ─► check_test ─► Examiner ─► Sceptic ─► verdict ─► Clerk
              ▲            │ weak test
              └─ retry once┘
```

### Build
- **`run_tirion`:** calls `tirion.exe` headless with:
  - `--prompt`, `--cd <worktree>`, `--access workspace`, `--prompt-permission-mode fail-on-ask`, `--timeout`, `--format result-json`
  - a fixed `--session-id` per issue, with `--resume-existing`
  - a cost cap (`TIRION_SESSION_COST_CAP_USD`) and `--max-model-requests`
  - `--no-memory-auto-save`, so one issue's answer can't leak into another or skew the accuracy score
  - `--no-subagents`, and `--deny-tool` for what the role must not use
  - `--output-schema` for the Sceptic's veto and every other structured answer. It fails before the turn on unsupported routes, so try it on `claude-plan` first

  It reads the JSON result. It runs through Omega's `CommandSubagentRunner` (cookbook recipe 52) with `inheritEnv: false`, plus the variables Tirion needs.
- **`find_fix_version`:** binary search over published npm versions.
- **`bisect_commit`:** `git bisect run` between the last bad and first good version, saving progress after every step. When old commits won't install, the verdict stays at version level and says so.
- **`group_duplicates`:** groups issues with the same fixing commit or the same failing line.
- **Workflow:** Omega's `createWorkflowCheckpointer` with `SqliteWorkflowRunStore`, and one `threadId` per issue.
  - Raise `maxSupersteps` above 64.
  - On start, stop leftover Tirion processes and clean their worktrees.
  - Before a retry, reset the worktree (`git status`).
- **Tamper-evident log:**
  - Every step is written to `runs/` and also to Omega's audit ledger (`FileOmegaAuditLogStore` with a key, checked by `verifyChain()`). Check the exact API in omega-docs first.
  - `npm run verify-log` prints whether the chain is valid, the run's length and any gaps.
  - Why: it proves the 6-hour log wasn't edited, the rule judges check hardest, and it uses an Omega feature few teams will.
- **MCP servers per role:** headless Tirion loads every user-level MCP server. `run_tirion` gives each role only what it needs (`--mcp-config`): the Reproducer and Sceptic none, the Fixer read-only SonarQube.

### Models
- Every model call goes through Tirion on the Claude plan (profile `claude-plan`). Omega calls no model.
- The Sceptic uses a different model from the Reproducer, for example Sonnet against Opus.
- Night runs lean on Sonnet or Haiku. Backup: a second Tirion profile (ChatGPT free sign-in or Copilot).

**Done when:**
- 5 `eval/dev.json` issues run unattended.
- Killing and restarting the run repeats no finished step.
- `npm run verify-log` reports a valid chain across the restart.
- A 1–2 hour trial runs overnight.

---

## Phase 3 — SonarQube, fixes and report (Mon 21)

### Flow with the gate
SonarQube judges each test before the test may prove anything:
```
Reproducer ─► check_test ─► open_pr ─► sonar_gate ─► Examiner ─► Sceptic ─► verdict ─► Clerk
     ▲                                     │ gate failed or new issues
     └──── retry with SonarQube's findings ┘
```

### Build

| Tool | What it does |
|---|---|
| `open_pr` | One fixed branch name per issue; checks whether the PR exists before creating it. Runs `tirion secrets scan` before pushing. PRs go into the fork's `dev` |
| `sonar_gate` | Reads the gate for a PR's exact head commit from `GET https://sonarcloud.io/api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`, polling because the Free plan has no webhooks. Passes only when the gate is OK **and** the PR has zero new open issues (`GET https://sonarcloud.io/api/issues/search?componentKeys=<key>&pullRequest=<n>&issueStatuses=OPEN`), because the gate passed a test SonarQube flagged with S2699 (fork PR #4). "Not computed" counts as failed. Returns the issues' rules and lines, for the retry |
| `sonar_issues_at` | SonarQube issues on given lines of a file |
| `sonar_coverage` | Coverage before and after |
| `guard_diff` | Rejects changes to other tests, test, SonarQube or CI config, and new suppressions, `any` or skips |
| `hook_guard` | The `guard_diff` rules as a Tirion `PreToolUse` hook (`--hooks-config`): blocks the edit before it happens and logs the refusal |
| `budget` | Stops the night cleanly at the cost or request limit, and logs why |
| `report_data` | Calculates every number in the morning report from the ledger |
| Accuracy scorer | Compares the night's verdicts with `eval/dev.json`, and with `eval/holdout.json` only after a finished night. Reports the two scores separately, with a confusion table |

### Agents added
- **Fixer** (Tirion): only for small confirmed bugs. If the gate fails, it gets SonarQube's findings and tries again, at most twice.
- **Reporter** (Tirion, read-only): words the report. Every number in it comes from `report_data`.

### How SonarQube is used
1. **SonarQube is the referee of AI-written proof.** Every reproducing test goes through a PR, and a verdict counts only if `sonar_gate` passes: the gate is OK and SonarQube found no new issue. For example, rule S2699 flags a test with no assertions.
2. **Every fix goes through the same check** before a human sees it.
3. **"SonarQube already knew":** for each confirmed bug, check whether SonarQube had flagged those lines, and report the honest count.
4. **Coverage gain:** regression tests raise coverage, and the report shows it.
5. **Agents can't cheat:** they only get read-only SonarQube tools. The tools for marking issues accepted and hotspots safe are blocked, and the code reads the gate itself.
6. **Count the refusals honestly:** the report says "SonarQube rejected N agent tests" and "N edits blocked", even when N is zero. Never stage one: a staged demo disqualifies.

### What gets merged
- **Regression tests (already fixed):** auto-merge into fork `dev` only after both CI and `sonar_gate` pass.
- **Still-broken tests:** the PR stays open. Red CI shows the bug, and a passing `sonar_gate` shows the test is sound.
- **Fixes:** stay open as PRs and wait for a human.

### Morning report: `reports/morning-<date>.md` and a one-page HTML version
Written for a maintainer first, and published on **GitHub Pages** from this repo, so judges open one link.
- **Opens with "Close these N issues now":** each already-fixed issue, with its proof and a copy-ready reply. Then **"Confirmed bugs"**, with the fix PRs waiting.
- **Then the numbers:**
  - issues checked
  - verdict counts
  - accuracy, dev and holdout shown separately
  - SonarQube rejections of agent tests
  - fixes waiting for approval
  - the "already knew" count
  - coverage change
  - cost
  - restarts
- **Per issue:**
  - the verdict
  - links to the test, versions, commit, PR and gate result
  - a ready-to-paste reply for the maintainer
- **Honesty section:**
  - the Sceptic's vetoes
  - fixes SonarQube rejected
  - checks that didn't run
  - what went wrong

**Done when:**
- The dev issues are scored, and the scorer can score the holdout (it runs on it only after the night).
- The report is live on GitHub Pages.
- **The first 6+ hour run happens overnight**, with the PC kept awake. The holdout is then scored once.

---

## Phase 4 — Harden (Tue 22)

- Fix what the first night exposed, starting with the log and the honesty section.
- Write the full README:
  - what the agents do
  - how to run them
  - the other tools used: Claude Code for planning, review, AGENTS.md and the answer key
- Check for rivals with the same idea. Our differences: a real backlog, the fixing commit, published accuracy with a holdout, and a log that proves it wasn't edited.
- **Night 2 builds on night 1:** night 1's "could not reproduce" issues are saved to Omega memory, and night 2 rechecks them with a different approach. The report shows how many night 2 resolved.
- **One upstream PR, by you (optional, your call):**
  - You, not the agents, open one PR to iamkun/dayjs with the DST fix and its test, saying it was found and written with AI help.
  - The agents still never post upstream.
  - A maintainer's reaction or merge before the 23rd is the strongest "a real team would use it" proof.
- **Done when:** the `still-broken` gate is green on `main` on real code, and **a backup 6+ hour run happens overnight**, with the night-2 rechecks in its report.

**Not doing:** no extra agents, no second target repo, no dashboard UI, and nothing that risks the two 6-hour nights.

---

## Phase 5 — Ship (Wed 23)

**Demo video, 3 minutes:**

| Time | Shows |
|---|---|
| 0:00–0:20 | The hook: dayjs's CI was red for six weeks; on day one, Tirion found the real bug and fixed it. Then the backlog problem |
| 0:20–0:50 | Tirion building a tool; SonarQube flags an issue; Tirion fixes it |
| 0:50–1:30 | One issue end to end: fails on the old version, passes today, "fixed in vX by commit Y"; `npm run prove` confirms it live |
| 1:30–1:50 | A real refusal from the night's log: the gate rejects an agent's test, or a hook blocks an edit |
| 1:50–2:10 | A fix PR rejected by SonarQube, repaired by Tirion, then passing |
| 2:10–2:35 | Pull the plug mid-run; the restart continues without repeats; `verify-log` shows the chain is valid |
| 2:35–3:00 | The morning report on Pages: "close these N issues", holdout accuracy, the 6-hour log |

**Submission checklist:**
- [ ] Public repo with an MIT licence, README and `.env.example`, and no secrets
- [ ] SonarQube project link, with the gate passing on `main`
- [ ] A `runs/` log showing 6+ hours unattended, in a row
- [ ] The morning report, included, linked on GitHub Pages and shown in the video
- [ ] Holdout accuracy reported separately from dev accuracy, scored once after a finished night
- [ ] `npm run prove` and `npm run verify-log` documented in the README for judges
- [ ] Tirion session exports in `docs/tirion-sessions/`
- [ ] `tirion secrets scan` is clean
- [ ] Cost report from `tirion savings --export-html`, saved in `reports/`
- [ ] The video, 3 minutes or less
- [ ] The feedback form
- [ ] Omega starred on GitHub
- [ ] Posts on X and LinkedIn tagging @SonarSource, @FutureAGI_ and @WeMakeDevs, with the links added to the submission
- [ ] **Submitted by 20:00 IST**, which leaves 4 hours before the 23:59 deadline

**Ask in the WeMakeDevs Discord before Phase 3:**
1. Must the fork's main branch also pass the gate, or only our repo's?
2. May we use the built-in "Sonar way for agentic AI" gate? It is stricter on issues, but its documented conditions have no hotspot review, so don't switch without a yes. It was also not in our organisation's gate list on 19 Dec.
