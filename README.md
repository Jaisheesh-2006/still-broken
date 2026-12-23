# Still Broken?

**Old bug reports, rechecked overnight. With proof.**

Agents that recheck old [dayjs](https://github.com/iamkun/dayjs) (example repo here) bug reports overnight. By morning, each report has a verdict and a test that proves it.

**[Morning report](https://jaisheesh-2006.github.io/still-broken/)** · **[Demo video](https://youtu.be/vmPw9Aur6PU)** · **[The dayjs fork the agents work on](https://github.com/Jaisheesh-2006/dayjs-nightshift)**

![Architecture](docs/architecture.svg)

Each report gets one of four verdicts:
- **Still broken:** a test written from the report fails on today's dayjs.
- **Already fixed:** the test fails on the reported version and passes today. The record names the version that fixed it and, when the bisect finds it, the commit.
- **Duplicate:** two still-broken reports of the same bug.
- **Could not reproduce:** with the reason each attempt failed.

It runs on Omega (`@future-agi/omega-core` 1.5.0). Every model call goes through Tirion, and SonarQube Cloud judges every test and fix. Nothing is posted to iamkun/dayjs.

## Why this matters

Old bug reports stay open long after the bug is fixed. Nobody knows which ones, because checking means rebuilding each bug by hand. Projects that did check found many already fixed.

| Project or study | What they found | Source |
|---|---|---|
| Next.js | By 4 Sep 2026 it had closed 1,462 issues after an agent researched its backlog, including some closed outside that review. Of those closed issues, 543 (37%) were already fixed and 278 (19%) were duplicates. | [Next.js blog, 4 Sep 2026](https://nextjs.org/blog/how-we-closed-1500-github-issues) |
| Bootstrap | 230 open issues and PRs, a quarter of them over three years old. One agent triage session found 9 open items already fixed. | [Bootstrap blog, 15 Oct 2026](https://blog.getbootstrap.com/2026/10/15/triaging-bootstrap-with-claude-agents/) |
| OpenSSL | Almost 2,000 open issues in 2024, many idle for years, some fixed while the issue stayed open. In 2025 it closed nearly 500 at once, most because they could no longer be replicated, and wrote: "Mass closure events don't solve the issue backlog." | [2024 cleanup](https://openssl-library.org/post/2024-06-25-issue-cleanup/), [2026 post](https://openssl.foundation/news/reducing-the-issue-backlog) |
| Firefox, Eclipse and 4 more trackers | 17% of 188,319 bug reports were resolved as non-reproducible at least once. In a sample of 1,643 of those, 45% couldn't be reproduced because other changes had already fixed them. | [Joorabchi et al., MSR 2014](https://people.ece.ubc.ca/amesbah/resources/papers/mona-msr14.pdf) |
| dayjs (our target) | [987 open issues](https://github.com/iamkun/dayjs/issues?q=is%3Aissue+is%3Aopen): [935](https://github.com/iamkun/dayjs/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2025-12-23) opened over a year ago and [310](https://github.com/iamkun/dayjs/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2021-12-23) over five years ago. | GitHub search, counted 2026-12-23 11:22 UTC |

Other projects, counted the same day (11:22 to 11:24 UTC) with GitHub search. The counts include feature requests and questions, not only bugs.

| Repository | Open issues | Over 1 year old | Over 5 years old |
|---|---|---|---|
| vercel/next.js | [1,151](https://github.com/vercel/next.js/issues?q=is%3Aissue+is%3Aopen) | [613](https://github.com/vercel/next.js/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2025-12-23) | [15](https://github.com/vercel/next.js/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2021-12-23) |
| nodejs/node | [633](https://github.com/nodejs/node/issues?q=is%3Aissue+is%3Aopen) | [243](https://github.com/nodejs/node/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2025-12-23) | [51](https://github.com/nodejs/node/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2021-12-23) |
| twbs/bootstrap | [169](https://github.com/twbs/bootstrap/issues?q=is%3Aissue+is%3Aopen) | [53](https://github.com/twbs/bootstrap/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2025-12-23) | [2](https://github.com/twbs/bootstrap/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2021-12-23) |
| moment/moment | [41](https://github.com/moment/moment/issues?q=is%3Aissue+is%3Aopen) | [40](https://github.com/moment/moment/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2025-12-23) | [33](https://github.com/moment/moment/issues?q=is%3Aissue+is%3Aopen+created%3A%3C2021-12-23) |

Stale bots close by age, and age can't tell a fixed bug from a live one: Next.js says its stale workflow "closed some reports we should have kept", and a [study of 20 large projects](https://arxiv.org/abs/2305.18150) found a considerable drop in active contributors after they adopted Stale bot for pull requests.

Still Broken? backs each already-fixed or still-broken verdict with a test that ran on the reported version and on today's, and, for fixed bugs, the version that fixed them.

## Results

Three unattended nights on the real dayjs backlog checked 149 different issues. The rows add up to more (367), because later nights recheck some issues. Accuracy is measured against 30 issues checked by hand: 15 dev issues, used for tuning, and 15 holdout issues, never used for tuning and scored only once.

| Night | Length | Issues checked | Already fixed | Still broken | Dev | Holdout | Cost: night / with morning passes |
|---|---|---|---|---|---|---|---|
| 1 [`night-2026-12-20`](reports/morning-2026-12-21.md) | 6 h 23 min | 147 | 16 | 46 | 9/15 (60.0%) | not scored | $26.15 / not in its report |
| 2 [`night-2026-12-21`](reports/morning-2026-12-22.md) | 5 h 57 min | 106 | 17 | 36 | 14/15 (93.3%) | **12/15 (80.0%)** | $22.01 / $30.46 |
| 3 [`night-2026-12-22`](reports/morning-2026-12-23.md) (published) | 6 h 27 min | 114 | 20 | 42 | 13/15 (86.7%) | not scored again | $25.06 / $29.42 |

The published report is night 3's. The holdout score, 12/15, comes from night 2, the only night it was scored on.

Night 2 got 14 of 15 dev issues right, against night 1's 9. Two changes did it: fixes for night 1's misses (for example, a test's expected values must come from the issue, and the first prompt now gives the fork's lint rules and a frozen clock; see [PLAN.md](PLAN.md#night-1-and-its-fixes-2021-dec-done)), and Phase 4's duplicate check, which matched #1237 to #596.

Holdout details are in [reports/holdout-score.json](reports/holdout-score.json). All 5 fixing versions matched the answer key. The 3 misses were #1285 (could not reproduce) and two expected duplicates, #2249 and #2901, recorded as still broken. Issue counts come from each report, which counts the issues that failed or were paused at the deadline. The logs count only finished ones: 145, 105 and 113.

## What the agents do

Each issue gets one Omega workflow: Scout → Reproducer → check_test → open_pr → sonar_gate → Examiner → Sceptic → Judge → publish → Clerk. When a test is rejected, there is one retry, and it is told why.

- **Reproducer** (Tirion): writes one test from the issue. The issue text goes into the prompt as quoted data.
- **Sceptic** (Tirion, a different model, read-only): sees only the issue and the test, and can veto the test. The duplicate check also uses it, to judge whether two reports describe the same bug.
- **Fixer** (Tirion, the morning after): tries a small fix for a confirmed bug (under `src/`, at most 40 added lines). The fix goes into a fork PR that waits for a human, who should review it as a draft (see [Limits](#limits)).
- **Reporter** (Tirion, read-only): words the morning report with `{{placeholders}}`, and code fills in every number.
- **Code decides:** the Scout, Examiner, Judge and Clerk are tested code. They run each test on the reported version and on today's, find the fixing version, bisect the fixing commit, read the SonarQube gate and apply the verdict rules.

## Run it

You need Node 24, Git and PowerShell 7. Checking a saved verdict needs no keys and no model:

```
npm ci
npm run verify
npm run prove -- 1272
```

A night needs Tirion signed in, a clone of the fork next to this folder named `dayjs-nightshift` (with `npm ci` run in it), and a `.env` copied from `.env.example`:

```
npm run night -- --backlog --hours 7 --night-id night-2026-12-24
```

- Add `--after night-2026-12-22` to skip what an earlier night settled and recheck what it could not reproduce.
- Add `--dry-run` to print the queue without running it (with `--after`, it still saves that night's lessons to `runs/memory/`), or `--no-gate` to skip the fork PR and SonarQube.
- If a night stops, rerun the same command. It continues from the last finished step.

The morning after, run these in this order:

```
npm run duplicates -- --night-id night-2026-12-24
npm run fix -- --night-id night-2026-12-24
npm run bisect -- --night-id night-2026-12-24
npm run report -- --night-id night-2026-12-24 --words
```

The report goes to `reports/morning-<date>.md` and `docs/index.html`.

## Run the pull-the-plug test yourself

It needs the same setup as a night and costs about $0.56 in Tirion calls. Use a night ID that is new, so nothing is skipped on the first run.

With `--no-gate`, `.env` needs these variables. The values are safe examples, not ours:

```
TIRION_EXE=C:\Users\you\AppData\Local\Programs\tirion\tirion.exe
REPRODUCER_MODEL=claude-opus-5-5
SCEPTIC_MODEL=claude-sonnet-5-5
TIRION_SESSION_COST_CAP_USD=1
NIGHT_BUDGET_USD=5
AUDIT_LOG_KEY=replace-with-at-least-16-random-characters
TIRION_PROVIDER_PROFILE=claude-plan
```

- `TIRION_EXE` must be the absolute path of `tirion.exe`. The two models must differ. `AUDIT_LOG_KEY` must be at least 16 bytes; `verify-log` in step 4 needs the same key.
- `TIRION_PROVIDER_PROFILE` is the saved Tirion provider profile every night call uses (`--build-provider-profile`). Left empty, it defaults to `claude-plan`. If your saved profile has another name, put that name here.
- Optional: `FORK_DIR` (absolute path of the fork clone; default the `dayjs-nightshift` clone next to this folder), `NIGHT_MAX_REQUESTS`, and `GITHUB_TOKEN`. Without the gate, the token is only used to fetch issues, which also works unauthenticated (60 requests an hour). `SONAR_TOKEN` isn't needed.

1. Start a small night with the gate off, and watch its log in a second PowerShell window:
   ```
   npm run night -- --issues 929,1272,2266 --hours 1 --no-gate --night-id plug-2026-12-24a
   Get-Content runs\plug-2026-12-24a.log -Wait
   ```
2. Wait until `#929  issue_end  succeeded` and then `#1272  scout  ready` appear. Before `#1272  reproducer  written` appears, force-kill the night and its child processes. This command is for Windows:
   ```
   Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object CommandLine -like '*src/cli/night.js*' | ForEach-Object { taskkill /PID $_.ProcessId /T /F }
   ```
3. Run the same `npm run night` command again. The log should show:
   ```
   -  night_start  issues 929,1272,2266; ...
   #929  issue_skip  thread succeeded
   #1272  issue_start  resume from reproducer
   -  night_stop  night plug-2026-12-24a stopped (done): 2 done, 1 skipped, 0 failed, 0 paused, 0 not started
   ```
4. Check that the log was not edited: `npm run verify-log -- plug-2026-12-24a` should print `audit chain valid` and `log matches the chain`.

## Would a real team leave this running?

- **Right where it matters:** all 5 holdout issues that were already fixed got that verdict, each with the fixing version the answer key names (`fixVersion` 5 of 5 in [reports/holdout-score.json](reports/holdout-score.json)).
- **It throws out its own weak work:** the Sceptic vetoed 65 test attempts over 3 nights (26, 16 and 23 in the [night](runs/night-2026-12-20.log) [logs](runs/night-2026-12-21.log) [here](runs/night-2026-12-22.log)). The logs have 66 `sceptic  veto:` lines, but one, on #1137 in night 1, is a `sceptic_failed` crash, not a veto.
- **The guard hook blocked 10 edits** (0, 8 and 2 in the three reports' "Edits blocked by the guard hook" rows).
- **5 fixes were rejected by the fix gate after their retries:** #1492 and #2298 failed SonarQube's quality gate ([night 2 fix log](runs/night-2026-12-21-fix.log)), and #1240, #1390 and #2298 failed the fork's CI ([night 3 fix log](runs/night-2026-12-22-fix.log)). They stay out of the report's waiting fixes.
- **About $0.26 an issue:** night 3 cost $29.42 for 114 issues, morning passes included. The Reporter's own cost is not logged.
- **Safe to leave alone:** fixes wait for a human, every night has a budget ($100, see each `night_start` line) and the Fixer has its own, and nothing is posted to iamkun/dayjs.

## Proof for judges

| Judging area | Proof |
|---|---|
| Tirion and SonarQube | Tirion wrote all the code and tests. The sessions are exported one per phase in [docs/tirion-sessions/](docs/tirion-sessions/). `npm run verify`: lint clean, all 4,155 tests pass (1 skips itself inside Tirion's sandbox), and `src/` has 99.40% line and 94.46% branch coverage. The SonarQube gate passes on `main` with 97.7% coverage on new code ([dashboard](https://sonarcloud.io/dashboard?id=Jaisheesh-2006_still-broken)). |
| Omega | One checkpointed workflow per issue: [src/workflow/issue_workflow.js](src/workflow/issue_workflow.js), [src/workflow/night.js](src/workflow/night.js). Lessons kept in Omega memory: [src/tools/lessons.js](src/tools/lessons.js). Omega's audit chain: [src/tools/audit_chain.js](src/tools/audit_chain.js). |
| Tools working together | Tirion writes the test, the Omega workflow opens its fork PR, SonarQube judges it, and code reads the gate ([src/tools/sonar_gate.js](src/tools/sonar_gate.js)). Each issue's steps are in [runs/night-2026-12-21.log](runs/night-2026-12-21.log), and the test PRs are linked from [its report](reports/morning-2026-12-22.md). |
| Real-team usefulness | The [published report](https://jaisheesh-2006.github.io/still-broken/) (night 3) lists 20 issues to close with proof, 42 still broken with a failing test, and 30 fixes waiting for review. Holdout: 12/15, scored on night 2. `npm run prove -- 1272` reruns a verdict on your machine. |
| The 6-hour run | [runs/night-2026-12-20.log](runs/night-2026-12-20.log): 19:46:45Z to 02:10:10Z (6 h 23 min). [runs/night-2026-12-22.log](runs/night-2026-12-22.log): 17:27:31Z to 23:54:42Z (6 h 27 min). Both ran unattended, with 0 restarts. |
| Pull-the-plug test | [runs/plug-2026-12-23a.log](runs/plug-2026-12-23a.log): the run was force-killed during #1272's Reproducer. The restart skipped #929, which had finished, and logged `#1272 resume from reproducer`. Result: 2 done, 1 skipped, 0 failed. `npm run verify-log -- plug-2026-12-23a` gives `audit chain valid: 43 entries`. Earlier takes: [plug-2026-12-22a](runs/plug-2026-12-22a.log), [plug-2026-12-22b](runs/plug-2026-12-22b.log). |

`verify-log` needs our private `AUDIT_LOG_KEY`. Without it, compare against the chain hash in each fork PR's description.

## How Omega, SonarQube and Tirion are used

**Omega**
- **Checkpoints:** `createOmega` with `SqliteWorkflowRunStore` and `createWorkflowCheckpointer`, one thread per issue, so a killed night resumes at its last finished step.
- **Workflows:** the night and the three morning passes (duplicates, fix, bisect) are Omega workflows with a lock, a budget and one log each.
- **Memory:** what a night could not reproduce becomes an operational lesson (`recordOperationalLesson` in a `SqliteMemoryStore`). On night 2, 31 of 72 rechecks were resolved; on night 3, 4 of 43.
- **Workers and audit:** each Tirion role is an Omega delegated worker (implementer or reviewer). Every log line is hashed into Omega's audit chain and checked with `verifyChain()`.

**SonarQube**
- **Referee:** every reproducing test goes to a fork PR. A verdict counts only when the gate passes and SonarQube finds no new issue, read from the API for that exact commit.
- **Fixes:** fixes pass through the same gate. Failed conditions (for example `new_coverage 0.0 (needs 80)`) go back to the Fixer for its retry.
- **No cheating:** agents can't mark issues accepted or hotspots safe, and the gate is never edited. Only `eval/`, `runs/`, `reports/` and `docs/` are excluded from analysis.
- **At night:** all 355 tests that got a gate result passed (110, 119 and 126 in the three night logs), and 2 gate checks timed out (one each on nights 1 and 3).
- **In the morning:** SonarQube rejected 13 fix attempts on 9 issues (`sonar_gate_error` and `sonar_new_issues` in the [night 2](runs/night-2026-12-21-fix.log) and [night 3](runs/night-2026-12-22-fix.log) fix logs: 10 and 3). 6 of those issues passed after a retry: #774, #1137, #1245, #1525, #1327 and #1423. `ci_failed` lines are the fork's CI, not SonarQube, and are not counted here.
- **Our own code:** SonarQube flagged 4 backtracking regexes (S8786) in [PR #5](https://github.com/Jaisheesh-2006/still-broken/pull/5) and 4 sorts without a compare function (S2871) in [PR #9](https://github.com/Jaisheesh-2006/still-broken/pull/9). Tirion fixed all 8 at the cause, with no suppressions.
- **This repo:** the gate passes on `main` (new-code coverage 97.7%, 100% of new hotspots reviewed).

**Tirion**
- **Builder:** wrote all the code and tests. The tests come from an independent subagent that sees only each function's contract ([AGENTS.md](AGENTS.md)).
- **Every model call at night:** `tirion.exe` runs headless with `--access workspace --prompt-permission-mode fail-on-ask`, a timeout, a cost cap and a fixed session ID per issue, role and night.
- **Separate roles:** the Reproducer and Sceptic use different models. The Sceptic and Reporter are read-only through `--deny-tool`.
- **Guard hook:** it blocks edits that cheat, such as skipped tests or coverage-ignore comments. It blocked 8 edits on night 2 and 2 on night 3.
- **Shared slash commands** in `.tirion/prompts/`:
  - `/start-phase <phase> <name>`: reads the wiki and PLAN.md, switches to the phase branch and proposes a plan.
  - `/fix-review <findings>`: confirms each pasted review finding in the code and fixes it, with tests from a fresh subagent.
  - `/contract-tests <paths>`: writes each export's JSDoc contract and gives only that to a fresh subagent, which writes the tests.
  - `/sonar-check <pr>`: read-only; reports a PR's gate, new issues and unreviewed hotspots from the SonarQube MCP.
  - `/night-check <nightId>`: read-only; runs `verify-log`, sums up the night's log and compares verdicts with `eval/dev.json` only.
  - `/wrap-phase <phase>`: runs AGENTS.md's wrap steps in order: verify, wiki, PLAN.md, PR text.
- **The `writing-prompts` skill** (`.tirion/skills/writing-prompts/`) is used for every subagent brief and agent prompt, including the black-box test writers'.

## Limits

- Verdicts come from tests a model wrote. The dev and holdout scores show how often they match the hand-checked answers.
- Candidate fixes pass the fork's tests and the SonarQube gate, but some are narrow patches for the reported case. Review them as drafts.
- The #1460 test uses `assert.doesNotThrow`, which the test runner does not count as an assertion.
- The Reporter's own cost is not logged, so the report's totals leave it out.
- The pull-the-plug test ran with the gate off, so no run has been killed during `open_pr` or `sonar_gate`.
- A night stops starting work 33 min before its deadline, so `--hours 6.5` gives under 6 h. Use `--hours 7`.
- Morning reports are named by date, so two nights that end on the same UTC day write the same report file.
- A duplicate is found only when its original has a still-broken record. 3 of night 2's 4 misses were expected duplicates (#2459, #2249, #2901).
- A time zone given only in words ("I'm in London") is not found. Old dayjs commits that won't build keep a version-level answer, and the record says why.

## Tools used

- **Tirion** wrote all the code and tests. The tests come from independent Tirion subagents. The sessions are in [docs/tirion-sessions/](docs/tirion-sessions/).
- **Claude (Anthropic)** helped with planning, research, reviewing Tirion's work, drafting prompts for Tirion, drafting AGENTS.md and the hand-checked answer key in `eval/`, and making the demo video.
- **ElevenLabs** voiced the demo video and the published morning report's voice note, a one-time recording for that night.

## Issues we reported upstream

- **Omega:** [FileOmegaAuditLogStore.record() fails on Windows: directory fsync throws EPERM, so the anchor is never written and verifyChain() reports length_anchor_mismatch](https://github.com/future-agi/omega/issues/630) (future-agi/omega#630). Our workaround is `src/tools/audit_chain.js`. It writes the chain with Omega's own `makeEntry` and `makeAuditChainAnchor`, skipping the directory fsync, and `npm run verify-log` checks it with Omega's `verifyChain()`.

## Licence

MIT, see `LICENSE`.
