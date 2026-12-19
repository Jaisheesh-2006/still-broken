# Still Broken? — Night Shift hackathon plan

> Working title. Check the name is free on GitHub before creating the repo; "Nightshift" is already taken by several projects.

**One line:** every open-source project has a pile of old bug reports nobody has time to recheck. Still Broken? works through them overnight and, for each one, comes back with proof: a failing test, or the exact version and commit that fixed it.

- Event: WeMakeDevs Night Shift, online, 17–23 Dec 2026. **Submissions close Wed 23 Dec, 23:59 IST.**
- Official pages: [overview](https://www.wemakedevs.org/hackathons/nightshift) · [rules](https://www.wemakedevs.org/hackathons/nightshift/rules) · [resources](https://www.wemakedevs.org/hackathons/nightshift/resources)
- Target project: [iamkun/dayjs](https://github.com/iamkun/dayjs) (MIT, small, fast tests, 987 open issues, 847 from before 2025).

---

## 1. The problem

- Maintainers cannot recheck hundreds of old bug reports, so backlogs only grow.
- Many reports are already fixed or are duplicates. When Next.js cleaned up its backlog, 37% of the 1,462 issues it closed were already fixed and 19% were duplicates ([source](https://nextjs.org/blog/how-we-closed-1500-github-issues)).
- Stale bots close issues by age, which buries real bugs.
- dayjs shows the pain: 987 open issues, and few pull requests merged in recent months.

## 2. What it does

For each old bug report, by morning:

| Verdict | Proof attached |
|---|---|
| **Still broken** | A test that reproduces the bug and fails on an assertion on today's code |
| **Already fixed** | The same test fails on the reported version and passes today, plus the first version and the commit that fixed it |
| **Duplicate** | Two reports fixed by the same commit, or whose tests fail on the same line |
| **Could not reproduce** | What was tried, and what information is missing. Rechecked on a later night |

Then:
- Every reproducing test becomes a **permanent regression test** in the fork, so a fixed bug can't come back unnoticed.
- Small confirmed bugs get a **fix by Tirion**, gated by SonarQube, left as a pull request for a human.
- The **morning report** lists every verdict with its proof and a ready-to-paste reply for each issue.

### Out of scope (on purpose)
- Posting, commenting or closing anything on the real dayjs project. Everything happens in our fork.
- Merging fixes without a human. Only regression tests merge automatically, and only after SonarQube passes them.
- Other chores (dependencies, docs, flaky tests). One problem, solved fully.

## 3. Why it can win

| What judges look for | How we deliver it |
|---|---|
| Real chore, real data | Real reports from real users on a well-known project, not a made-up sample app |
| Proof, not claims | Every verdict carries a runnable test or a commit; code computes the verdict, not the AI |
| Honesty | Verdict accuracy measured against 30 hand-checked issues and published; "could not reproduce" is a normal result |
| Strong demo moment | "Issue #1234 from 2019 was fixed in v1.11.3 by commit abc" |
| Differs from rivals | The closest entries triage made-up issues in their own small project; none finds the fixing commit or measures accuracy |

---

## 4. How each point is earned

| Criterion (points) | What we do |
|---|---|
| **Tirion + SonarQube (25)** | The whole project is built with Tirion, sessions saved as evidence. Tirion writes every reproducing test and fix. SonarQube checks every test and fix by pull request, and its findings are fed back to Tirion |
| **Omega (25)** | Four agents with clear roles and handoffs. Checkpoint after every step; a restart skips finished work. 6+ hour unattended run with a readable log. Omega memory rechecks unclear issues on later nights |
| **Tools working together (20)** | "Best" tier: Omega sends every code change to Tirion, and nothing merges until SonarQube passes it on the exact commit it analysed |
| **Would a real team run it? (20)** | Nothing touches the real project, verdicts carry proof, accuracy is published, cost is capped, anti-cheat checks reject bad tests and fixes |
| **Demo video (10)** | A planned 3-minute script (section 13) with a clear before/after and a live pull-the-plug test |

---

## 5. Rules checklist

- [ ] Built with Tirion as the main tool. Claude Code is used only for planning, review and research, and is listed in the README.
- [ ] Agents run on Omega.
- [ ] Public repo, created during the hackathon, with an open-source licence (MIT), a README and no secrets.
- [ ] SonarQube Cloud project connected; quality gate passes on `main`; the gate is never weakened.
- [ ] At least 6 hours unattended, in a row, during the hackathon, with a timestamped log in `runs/`.
- [ ] Pull-the-plug test passes and is shown in the video.
- [ ] Demo video of 3 minutes or less showing Tirion with SonarQube, the agents working, and the restart.
- [ ] Feedback form filled in when submitting.
- [ ] No employer code, data or secrets. No faked logs or staged demo.

---

## 6. Two repositories

| Repo | What it is | SonarQube |
|---|---|---|
| **`still-broken`** (ours) | The agent system, built with Tirion | Must pass the gate on `main` (required by the rules). Needs real unit tests for 80% coverage |
| **`dayjs` fork** | Where the agents work: tests, regression tests and fix pull requests | Checks every pull request the agents open |

**Fork setup (needed because SonarQube Free only analyses pull requests into `main`):**
1. Fork dayjs.
2. Find the newest commit on `dev` where the tests pass; dayjs's own CI was failing on 18 Dec.
3. Create `main` from that commit and make it the fork's default branch.
4. Add a GitHub Actions workflow that runs the tests with coverage and sends the results to SonarQube, because automatic analysis does not measure coverage.

---

## 7. Agents and the workflow

### Roles

| Agent | Kind | Job |
|---|---|---|
| **Scout** | Code only | Picks the next candidate issue and prepares its data |
| **Reproducer** | Tirion | Reads the issue and writes one test that reproduces the reported behaviour |
| **Examiner** | Code only | Runs the test on the reported version and today's code, finds the fixing version and commit, checks duplicates, and decides the verdict |
| **Sceptic** | Tirion, different model, read-only | Sees only the issue and the test, never the Reproducer's reasoning, and answers whether the test checks what the reporter described. Can veto a verdict |
| **Fixer** | Tirion | For small confirmed bugs only: writes the fix, then repairs it from SonarQube's findings if the gate fails |
| **Clerk** | Code only | Opens pull requests, records verdicts in the ledger and writes the log |
| **Reporter** | Tirion, read-only | Turns the ledger into the morning report's wording; every number comes from code |

Roles marked "code only" are plain Omega workflow steps. Only the Reproducer, Sceptic, Fixer and Reporter call a model, and **all four do it through Tirion**, run by Omega as command-line workers (cookbook recipe 52). Omega itself calls no model directly, so there is no API key to manage.

### Workflow for one issue

```
Scout ──► Reproducer (Tirion) ──► check_test ──► Examiner ──► Sceptic
                ▲                     │ weak test        │
                └──── retry once ◄────┘                  ▼
                                                    verdict
            ┌───────────────┬───────────────┬──────────┴────────┐
       still broken    already fixed      duplicate      could not reproduce
            │               │                 │                   │
     small? ─► Fixer   regression test   link to the       save to memory,
     (Tirion) ─► PR    ─► PR ─► gate     original issue    recheck later
     ─► SonarQube gate ─► auto-merge
     ─► wait for human   into fork main
            └───────────────┴─────► Clerk: ledger + log ◄───────┘
```

### Verdict rules (decided by code, not by the AI)

- **Still broken:** the test fails **on an assertion** on today's code. Crashes, import errors or syntax errors do not count.
- **Already fixed:** fails on an assertion on the reported version, passes on today's code, and a fixing version is found.
- **Duplicate:** the same fixing commit, or the same failing line.
- **Could not reproduce:** two attempts failed, or the Sceptic vetoed both.
- Every verdict needs the test to have passed `check_test` and its pull request to have passed SonarQube.

### Finding the fix, in two levels
1. **Version search (always):** binary search over published npm versions of dayjs. Cheap and reliable.
2. **Commit search (when possible):** `git bisect` between the last bad and first good version. Old commits may not install cleanly; when that happens the verdict still stands at version level and says so.

---

## 8. Tools written as code

Rule: **code does everything that has one correct answer; the AI only does what needs judgement.** Tirion writes all of these, with unit tests.

| Area | Tool | What it does |
|---|---|---|
| Intake | `fetch_issues` | Downloads issues from GitHub once and caches them, so a restart doesn't refetch |
| | `pick_candidates` | Keeps bug reports with a code sample and an expected result; drops feature requests and issues with a linked fix PR |
| Proof | `install_version` | Installs a given dayjs version into its own cached folder |
| | `run_repro` | Runs one test on one version and returns `passed`, `failed_assertion` or `crashed` |
| | `check_test` | Rejects tests with no assertions, skipped tests, or expected values not taken from the issue |
| | `find_fix_version` | Binary search over npm versions |
| | `bisect_commit` | Automated `git bisect run`, with progress saved so a restart continues |
| | `group_duplicates` | Same fixing commit or same failing line |
| SonarQube | `sonar_gate` | Gate result for a PR on its exact head commit; "not computed" counts as failed |
| | `sonar_issues_at` | SonarQube issues on given lines of a file |
| | `sonar_coverage` | Coverage before and after |
| Changes | `run_tirion` | Calls Tirion with fixed settings, a session ID per issue, a time limit and a cost cap; reads its JSON result |
| | `guard_diff` | Rejects changes to other tests, test or SonarQube config, CI files, or new suppressions, `any` or skips |
| | `open_pr` | Fixed branch name per issue; checks whether the PR exists before creating it |
| Records | `ledger` | One record per issue: verdict, proof files, versions, commit, gate result, cost |
| | `log` | Readable timestamped log in `runs/` |
| | `budget` | Stops the night cleanly at the cost or request limit |
| | `report_data` | Calculates every number in the morning report from the ledger |

---

## 9. SonarQube's role

1. **Every reproducing test goes through SonarQube.** A verdict only counts once its test's pull request passes the gate (for example, rule S2699 rejects tests with no assertions). This puts SonarQube in every verdict, not just the fixes.
2. **Every fix goes through the gate.** If it fails, the Fixer gets SonarQube's findings and tries again, at most twice. The log shows the "found, then fixed" moment.
3. **"SonarQube already knew."** For every confirmed bug, `sonar_issues_at` checks whether SonarQube had flagged those lines. The report gives the total, for example "4 of 19 confirmed bugs were on lines SonarQube had already flagged", reported honestly even if it is low.
4. **Coverage goes up.** Regression tests raise coverage, which SonarQube measures and the report shows.
5. **The agents can't cheat the gate.** They never get SonarQube's tools for marking issues "accepted" or hotspots "safe"; only read tools are enabled.
6. **Independent check.** Omega reads the gate through SonarQube's API itself and never trusts Tirion's own report of success.

**Connection details**
- Tirion gets a token-based SonarQube MCP server (the browser sign-in version does not start in headless runs) with only read tools enabled, and `--required` so a run stops if SonarQube is unreachable.
- Omega reads `GET https://sonarcloud.io/api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`.
- Free plan has no webhooks, so the gate is polled.
- Vortex is not used; the organisers confirmed by email that it is not needed.

---

## 10. Crash safety (the pull-the-plug test)

- **Omega checkpointer:** `createWorkflowCheckpointer` with `SqliteWorkflowRunStore` and one `threadId` per issue. A restart with the same thread ID skips finished steps.
- **The interrupted step reruns, so every step must be safe to repeat:**
  - Tirion: fixed `--session-id` per issue with `--resume-existing`; on restart, check `git status` in the worktree and reset it before retrying.
  - Pull requests: fixed branch name; check before creating.
  - Bisect: progress saved after every step.
  - Ledger: written by issue ID, so a repeat overwrites instead of duplicating.
- **Raise `maxSupersteps`** above the default of 64, which counts across resumes.
- **On start:** find and stop leftover Tirion processes, then clean their worktrees.
- **Demo:** kill the process in the middle of a Tirion run and again in the middle of a bisect; restart and show in the log that nothing finished was repeated.

---

## 11. Safety and anti-cheat

- **Test checks:** a test counts only if it fails on an assertion, has assertions, and uses the values from the issue.
- **Independent review:** the Sceptic sees only the issue and the test, and can veto.
- **Locked files:** `guard_diff` blocks changes to other tests, config, CI, suppressions, `any` and skips. Tirion hooks also block edits to protected files.
- **Limits:**
  - Tirion: `--access workspace`, `--prompt-permission-mode fail-on-ask`, a time limit per run, and `TIRION_SESSION_COST_CAP_USD`.
  - Night: an overall budget across the night.
  - Retries: at most two per issue.
- **GitHub token:** scoped to the fork only, contents and pull requests.
- **Untrusted text:** issue text is treated as data and never as instructions. Agents never run code copied from an issue outside the test sandbox.
- **No posting:** nothing is posted to the real dayjs repository.

---

## 12. Morning report

- **Format:** `reports/morning-<date>.md`, a one-page HTML version, and optionally a Discord message.
- **Top section:**
  - issues checked
  - verdict counts
  - fixes waiting for approval
  - SonarQube "already knew" count
  - coverage change
  - cost
  - restarts
- **Per issue:** the verdict, the proof links (test, versions, commit, PR, gate result) and a ready-to-paste reply for the maintainer.
- **Honesty section:**
  - verdicts the Sceptic vetoed
  - fixes SonarQube rejected
  - checks that did not run
  - everything that went wrong
- **Bonus prize:** a short, honest, easy-to-read report also targets the AirPods prize.

---

## 13. Demo video (3 minutes)

| Time | Shows |
|---|---|
| 0:00–0:20 | The problem: dayjs's 987 open issues; "nobody has time to recheck these" |
| 0:20–0:50 | Building with Tirion: a session writing a tool, SonarQube flagging an issue, Tirion fixing it |
| 0:50–1:40 | One issue end to end: the test fails on the old version, passes today; "fixed in v1.11.3 by commit abc" |
| 1:40–2:10 | A fix PR rejected by SonarQube, repaired by Tirion, then passing |
| 2:10–2:40 | Pull the plug: kill mid-run, restart, the log shows it continuing without repeats |
| 2:40–3:00 | The morning report: counts, accuracy against hand-checked issues, the 6-hour log |

---

## 14. Tech stack and setup

- **Node:** 24 on Windows 11 (Omega needs 22.18 or later).
- **Omega:** `@future-agi/omega-core` pinned to **1.5.0** (CLI 1.5.0 installed 18 Dec) (very new: pin and don't upgrade during the week). Use the `@future-agi/...` package names; the docs often show `@omega/core`.
- **Tirion:**
  - Pin the version you install.
  - Use PowerShell 7 as its shell (Git Bash isn't sandboxed).
  - Call the real `tirion.exe`, not an npm `.cmd` shim, because Omega starts processes without a shell.
- **Child process environment:** Omega passes only a few environment variables to child processes, so add `USERPROFILE`, `APPDATA`, `LOCALAPPDATA` and the tokens explicitly.
- **Models:**
  - Every model call goes through Tirion, on the Claude Max 5x plan (profile `claude-plan`, connected and tested 18 Dec).
  - Omega calls no model itself: Anthropic doesn't allow third-party apps to use plan credentials, and Omega's `runAgent` would need a metered API key.
  - The Sceptic uses a different model from the Reproducer (for example Sonnet vs Opus); overnight runs lean on Sonnet/Haiku to save the weekly limit.
  - Backup if the plan's limits stop a night: add a second Tirion profile (free ChatGPT sign-in or Copilot). If a free API key is ever added for Omega, avoid Gemini through the OpenAI-compatible route; it currently fails in Omega.
- **Fallback:** if crash recovery doesn't work reliably on Windows, run Omega in WSL2.
- **Keep the PC awake** during the night run (Windows power settings).

---

## 15. Schedule (all dates IST)

| Day | Goal | Done when |
|---|---|---|
| **Fri 18 Dec** | Setup and risk test | Tirion and Omega installed; a tiny Omega workflow starts Tirion, gets killed mid-run, restarts and resumes cleanly on Windows (if not, switch to WSL2); both repos on GitHub and connected to SonarQube; dayjs fork has a green `main`; model choice made; 30 issues picked for hand-checking |
| **Sat 19 Dec** | Proof tools | `fetch_issues`, `pick_candidates`, `install_version`, `run_repro`, `check_test`, `ledger`, `log` written by Tirion with tests; one issue goes end to end by hand |
| **Sun 20 Dec** | The pipeline | Omega workflow with Scout, Reproducer, Examiner and Sceptic; version search and bisect; duplicates; checkpoints; restart works; 1–2 hour trial run overnight |
| **Mon 21 Dec** | SonarQube and fixes | Test and fix PRs, `sonar_gate`, Fixer retry loop, `guard_diff`, "already knew" count, coverage in CI, morning report; hand-checked accuracy measured; **first full 6+ hour run overnight** |
| **Tue 22 Dec** | Harden | Fix what the first run exposed; README; `still-broken` gate passing on `main`; **backup 6+ hour run overnight** |
| **Wed 23 Dec** | Ship | Demo video, posts on X and LinkedIn, feedback form, final checks; **submit by 20:00**, leaving 4 hours of buffer before the 23:59 deadline |

**Fallback:** if the pipeline is not working end to end by Sun 20 evening, cut the Fixer and the commit-level bisect. Version-level verdicts with tests and SonarQube still make a complete project.

### Build phases (what to hand Tirion)

Every phase ends the same way:
1. Push, and check the SonarQube gate is green.
2. Export that phase's Tirion sessions with `tirion sessions export <id> --html --output docs/tirion-sessions/`; `tirion sessions list` shows the IDs.
3. Commit the exports. These files are the evidence that Tirion built the project.

| Phase | Who | Tasks | Done when |
|---|---|---|---|
| **0. Start** (Fri 18) | You | Create the empty `still-broken` repo, clone it, copy in `PLAN.md` and `AGENTS.md`, and `answer-key/key.json` and `answer-key/answer-key.md` into `eval/` (not `check.cjs` or `repros/`: Tirion writes the scorer), then open Tirion in that folder | Tirion opens in the repo |
| | Tirion | Read `AGENTS.md` and `PLAN.md`, then build the Node 24 skeleton (prompt: `prompts/tirion-01-phase0.md`): `@future-agi/omega-core@1.5.0` pinned, test runner with coverage, linter, `sonar-project.properties`, the GitHub Actions workflow that runs the tests and the SonarQube scan with `SONAR_TOKEN`, `.env.example`, MIT licence, `runs/` | First push; Actions green; SonarQube shows an analysis with coverage |
| | You | Fork dayjs, create `main` from the newest green `dev` commit, make it the default branch; a second SonarQube project for the fork | Fork `main` green |
| | Tirion | In the fork: a GitHub Actions workflow that runs the dayjs tests with coverage and the SonarQube scan | The fork's first PR shows a SonarQube gate result |
| **1. Proof tools** (Sat 19) | Tirion | `fetch_issues`, `pick_candidates`, `install_version`, `run_repro`, `check_test`, `ledger`, `log`, each with unit tests | One issue from `answer-key.md` taken through by running the tools by hand gives the same verdict as the key |
| **2. Pipeline** (Sun 20) | Tirion | The Omega workflow: Scout, Reproducer, Examiner, Sceptic; `find_fix_version`, `bisect_commit`, `group_duplicates`; SQLite checkpoints; `run_tirion` with a fixed session ID | 5 key issues run unattended; a kill and restart repeats nothing; a 1–2 hour trial overnight |
| **3. SonarQube and fixes** (Mon 21) | Tirion | `open_pr`, `sonar_gate`, `sonar_issues_at`, `sonar_coverage`, `guard_diff`, the Fixer and its retry loop, `report_data`, the Reporter, `budget` | All 30 key issues scored for accuracy; **first 6+ hour run overnight** |
| **4. Harden** (Tue 22) | Tirion | Fix what the run exposed; README (lists Claude Code as the planning and review tool) | `main` gate green on real code; **backup 6+ hour run overnight** |
| **5. Ship** (Wed 23) | You | Video, posts, feedback form, star Omega, submit | Submitted by 20:00 IST |

**Rule for Claude Code:** planning, review, research and the answer key only. Claude Code never edits files in `still-broken` or the fork.

---

## 16. How we work

1. Agree the next piece here (Claude Code).
2. Claude writes a precise instruction for it.
3. You paste the instruction into Tirion; Tirion writes the code and tests.
4. Claude reviews the result; Tirion fixes what was found.
5. Commit often; Tirion's saved sessions are the evidence that Tirion built the project.
6. The README lists Claude Code as a planning and review tool.

---

## 17. Risks

| Risk | What we do |
|---|---|
| Omega crash recovery fails on Windows | **Tested 18 Dec: passed on Windows.** Workflow killed mid-Tirion, resumed from checkpoint, finished steps not repeated, the in-flight Tirion step reran. WSL2 stays the fallback |
| Wrong "still broken" verdicts | Assertion-only failures, `check_test`, the Sceptic, and published accuracy |
| Many issues can't be reproduced | Expected and reported honestly; recheck on later nights |
| Old dayjs versions or commits won't install | Version-level search always works; commit level is a bonus |
| SonarQube seen as decoration | It gates every test and fix, provides the "already knew" count and coverage, and is read independently |
| Model limits or cost stop the night | `budget` tool, cost caps, a fallback model, and a clean stop that is logged |
| Agents cheat the checks | `guard_diff`, protected files, read-only SonarQube tools, two-retry limit |
| A rival ships the same idea | Real public backlog, fixing commit and published accuracy are the differences; recheck rivals on Sun 20 |
| No 6-hour run by the deadline | Two planned run nights (Mon and Tue) |

---

## 18. Questions to ask in the WeMakeDevs Discord

1. Which quality gate counts: the default "Sonar way", or may we use the built-in "Sonar way for agentic AI"?
2. Must the target fork's `main` also pass the gate, or only our own repo's?
3. Is switching off "ignore coverage and duplication on small changes" allowed? It makes the gate stricter, not weaker.

---

## 19. Submission checklist

- [ ] Public `still-broken` repo with README (what the agents do, how to run them, other tools used), MIT licence, `.env.example`, no secrets
- [ ] SonarQube Cloud project link with the gate passing on `main`
- [ ] `runs/` log showing 6+ hours unattended
- [ ] Morning report included and shown in the video
- [ ] Demo video, 3 minutes or less
- [ ] Feedback form
- [ ] Omega starred on GitHub (HomeView draw)
- [ ] Posts on X and LinkedIn tagging @SonarSource, @FutureAGI_ and @WeMakeDevs (keyboard prize), links added to the submission
- [ ] Submitted on the WeMakeDevs project page before Wed 23 Dec 23:59 IST

---

## Fallback idea

If Still Broken? fails the day-1 risk test for reasons specific to dayjs, switch to **Suppression retrial** on [ether/etherpad](https://github.com/ether/etherpad): retry every `@ts-ignore` and `eslint-disable`, then delete it, have Tirion fix the code it hid, or keep it with a reason and expiry. Most of the tools above (`run_tirion`, `guard_diff`, `open_pr`, `sonar_gate`, `ledger`, `log`, `budget`, `report_data`) carry over unchanged.
