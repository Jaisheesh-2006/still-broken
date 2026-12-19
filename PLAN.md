# Still Broken? — build plan, phase by phase

What the project is, the rules and the gotchas are in `AGENTS.md`. This file only splits the work into phases. Each phase lists what to build, the design details it needs, and what counts as done.

**Every phase ends the same way:** tell Tirion "wrap this phase". AGENTS.md says what it then does: verify and update the wiki. Then you export the phase's sessions to `docs/tirion-sessions/`, add, commit and push, and check that the SonarQube gate is green.

**How each phase runs:** Tirion builds the phase; tests always come from an independent Tirion subagent (black-box; see AGENTS.md). Claude Code reviews, and Tirion fixes what the review finds.

| Phase | Day | Goal | Status |
|---|---|---|---|
| 0. Start | Fri 18 – Sat 19 | Skeleton, CI and SonarQube for `still-broken` | **Done** |
| 1. Fork and proof tools | Sat 19 | A green fork, plus the tools that prove a verdict | **In progress** (1a, the fork) |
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

### 1a. The fork: `Jaisheesh-2006/dayjs-nightshift` (doing now)
SonarQube project key: `Jaisheesh-2006_dayjs-nightshift`. Local clone: `C:\Users\Balagowni Jaisheesh\Desktop\Projects\dayjs-nightshift`.

**You:**
- [x] Enable Actions in the fork.
- [x] Disable the Release workflow (state: `disabled_manually`).
- [x] Import the fork into SonarQube Cloud. Its main branch is `dev`.
- [ ] Add the `SONAR_TOKEN` secret to the fork. Not checked: GitHub doesn't show secrets.
- [ ] Turn off Automatic analysis for `dayjs-nightshift`. Not checked: an analysis ran at import (19 Dec, 07:36 UTC).
- [x] Clone the fork with `core.autocrlf=false`.
- [ ] Run `npm ci`, then create the branch `ci/sonarqube`.

**Tirion** (session opened in the fork, using the fork prompt):
- [ ] Add the SonarQube scan to the fork's CI (`check.yml` calls `lint-test.yml`), with coverage from jest's lcov.
- [ ] Pin Node in CI instead of `lts/*`.
- [ ] Get a green baseline: find why the DST test fails, and fix it honestly.

**You, after Tirion:**
- [ ] Review the work (paste Tirion's reply to Claude Code).
- [ ] Commit, push, and open a PR from `ci/sonarqube` into `dev`.
- [ ] Merge once it's green.
- [ ] Export the fork session to `docs/tirion-sessions/fork-<id>.html`.
- [ ] Add Tirion's 5-line summary to the wiki.

**Design notes:**
- The base branch is `dev`, the default branch, which SonarQube takes as its main branch. The fork's old `main` is not used. All agent PRs go into `dev`.
- **Known red test:** in `test/plugin/timezone.test.js`, "DST edge cases vs moment › parses the fall-back overlap the same way as moment" expects `-04:00` and gets `-05:00`.
  - Upstream CI has been red since 6 Nov.
  - `src/` and `test/` are unchanged since the last green commit, `436bde0` (15 Sep). So the cause is outside the code: probably Node, ICU data or a dependency.
  - Fix the cause. Never skip or delete the test.
- Never push to `master`: `release.yml` runs semantic-release on it.
- The `test-tz` script calls Windows' `date` command, which waits for input. Run `npx cross-env TZ=<zone> jest` instead.

**Done when:** a PR into `dev` shows lint, tests and a SonarQube gate result, all green.

### 1b. Proof tools (`src/tools/`, each with unit tests)

| Tool | What it does |
|---|---|
| `fetch_issues` | Downloads open issues from iamkun/dayjs once, with the token, and caches them so a restart doesn't refetch |
| `pick_candidates` | Keeps bug reports with a code sample and an expected result; drops feature requests and issues with a linked fix PR |
| `install_version` | Installs one dayjs version into its own cached folder |
| `run_repro` | Runs one test on one version, with the timezone set inside node, and returns `passed`, `failed_assertion` or `crashed` |
| `check_test` | Rejects a test with no assertions, a skipped test, or expected values not taken from the issue |
| `ledger` | One record per issue, keyed by issue number: verdict, proof files, versions, commit, gate result, cost |
| `log` | One readable, timestamped line per step in `runs/` |

**Verdict rules (code decides):**
- **Still broken:** the test fails on an assertion on today's code. A crash, import error or syntax error doesn't count.
- **Already fixed:** the test fails on an assertion on the reported version, passes today, and a fixing version is found.
- **Duplicate:** the same fixing commit, or the same failing line.
- **Could not reproduce:** two attempts failed, or the Sceptic vetoed both.

**Done when:** one answer-key issue, taken through the tools by hand, gets the same verdict as `eval/key.json`.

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
  - a cost cap (`TIRION_SESSION_COST_CAP_USD`)

  It reads the JSON result. It runs through Omega's `CommandSubagentRunner` (cookbook recipe 52) with `inheritEnv: false`, plus the variables Tirion needs.
- **`find_fix_version`:** binary search over published npm versions.
- **`bisect_commit`:** `git bisect run` between the last bad and first good version, saving progress after every step. When old commits won't install, the verdict stays at version level and says so.
- **`group_duplicates`:** groups issues with the same fixing commit or the same failing line.
- **Workflow:** Omega's `createWorkflowCheckpointer` with `SqliteWorkflowRunStore`, and one `threadId` per issue.
  - Raise `maxSupersteps` above 64.
  - On start, stop leftover Tirion processes and clean their worktrees.
  - Before a retry, reset the worktree (`git status`).

### Models
- Every model call goes through Tirion on the Claude plan (profile `claude-plan`). Omega calls no model.
- The Sceptic uses a different model from the Reproducer, for example Sonnet against Opus.
- Night runs lean on Sonnet or Haiku. Backup: a second Tirion profile (ChatGPT free sign-in or Copilot).

**Done when:**
- 5 answer-key issues run unattended.
- Killing and restarting the run repeats no finished step.
- A 1–2 hour trial runs overnight.

---

## Phase 3 — SonarQube, fixes and report (Mon 21)

### Build

| Tool | What it does |
|---|---|
| `open_pr` | One fixed branch name per issue; checks whether the PR exists before creating it. PRs go into the fork's `dev` |
| `sonar_gate` | Reads the gate for a PR's exact head commit from `GET https://sonarcloud.io/api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`, polling because the Free plan has no webhooks. "Not computed" counts as failed |
| `sonar_issues_at` | SonarQube issues on given lines of a file |
| `sonar_coverage` | Coverage before and after |
| `guard_diff` | Rejects changes to other tests, test, SonarQube or CI config, and new suppressions, `any` or skips |
| `budget` | Stops the night cleanly at the cost or request limit, and logs why |
| `report_data` | Calculates every number in the morning report from the ledger |
| Accuracy scorer | Compares the night's verdicts with `eval/key.json` |

### Agents added
- **Fixer** (Tirion): only for small confirmed bugs. If the gate fails, it gets SonarQube's findings and tries again, at most twice.
- **Reporter** (Tirion, read-only): words the report. Every number in it comes from `report_data`.

### How SonarQube is used
1. **Every reproducing test goes through a PR and the gate.** A verdict counts only after its PR passes. For example, rule S2699 rejects tests with no assertions.
2. **Every fix goes through the gate** before a human sees it.
3. **"SonarQube already knew":** for each confirmed bug, check whether SonarQube had flagged those lines, and report the honest count.
4. **Coverage gain:** regression tests raise coverage, and the report shows it.
5. **Agents can't cheat:** they only get read-only SonarQube tools. The tools for marking issues accepted and hotspots safe are blocked, and the code reads the gate itself.

### What gets merged
- **Regression tests:** auto-merge into fork `dev` after the gate passes.
- **Fixes:** stay open as PRs and wait for a human.

### Morning report: `reports/morning-<date>.md` and a one-page HTML version
- **Top:**
  - issues checked
  - verdict counts
  - accuracy against the answer key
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

**Done when:** all 30 answer-key issues are scored for accuracy, and **the first 6+ hour run happens overnight**, with the PC kept awake.

---

## Phase 4 — Harden (Tue 22)

- Fix what the first night exposed, starting with the log and the honesty section.
- Write the full README:
  - what the agents do
  - how to run them
  - the other tools used: Claude Code for planning, review, AGENTS.md and the answer key
- Check for rivals with the same idea. Our differences: a real backlog, the fixing commit, and published accuracy.
- **Done when:** the `still-broken` gate is green on `main` on real code, and **a backup 6+ hour run happens overnight**.

---

## Phase 5 — Ship (Wed 23)

**Demo video, 3 minutes:**

| Time | Shows |
|---|---|
| 0:00–0:20 | The problem: dayjs's open backlog |
| 0:20–0:50 | Tirion building a tool; SonarQube flags an issue; Tirion fixes it |
| 0:50–1:40 | One issue end to end: fails on the old version, passes today, "fixed in vX by commit Y" |
| 1:40–2:10 | A fix PR rejected by SonarQube, repaired by Tirion, then passing |
| 2:10–2:40 | Pull the plug mid-run; the restart continues without repeats |
| 2:40–3:00 | The morning report, accuracy and the 6-hour log |

**Submission checklist:**
- [ ] Public repo with an MIT licence, README and `.env.example`, and no secrets
- [ ] SonarQube project link, with the gate passing on `main`
- [ ] A `runs/` log showing 6+ hours unattended, in a row
- [ ] The morning report, included and shown in the video
- [ ] Tirion session exports in `docs/tirion-sessions/`
- [ ] The video, 3 minutes or less
- [ ] The feedback form
- [ ] Omega starred on GitHub
- [ ] Posts on X and LinkedIn tagging @SonarSource, @FutureAGI_ and @WeMakeDevs, with the links added to the submission
- [ ] **Submitted by 20:00 IST**, which leaves 4 hours before the 23:59 deadline

**Ask in the WeMakeDevs Discord before Phase 3:**
1. Must the fork's main branch also pass the gate, or only our repo's?
2. May we use the built-in "Sonar way for agentic AI" gate?
