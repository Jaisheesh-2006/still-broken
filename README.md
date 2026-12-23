# Still Broken?

Every open-source project has a pile of old bug reports nobody has time to recheck. Still Broken? is a small team of agents that works through old [dayjs](https://github.com/iamkun/dayjs) bug reports overnight. In the morning, each report has a verdict with proof:

| Verdict | Proof |
|---|---|
| Still broken | A test written from the report that fails on today's dayjs |
| Already fixed | The same test fails on the reported version and passes today, with the version that fixed it and, where the bisect finds it, the commit |
| Duplicate | Two still-broken reports whose tests both fail today, judged to be the same bug |
| Could not reproduce | Why each attempt failed |

It runs on Omega (`@future-agi/omega-core`), makes every model call through Tirion, and lets SonarQube Cloud judge every test and fix. It works only on [our dayjs fork](https://github.com/Jaisheesh-2006/dayjs-nightshift) and never posts to the real project.

**Status:** Phase 4 is built. Night 1 has run (below); night 2, which scores the holdout, has not.

- SonarQube project: [Jaisheesh-2006_still-broken](https://sonarcloud.io/dashboard?id=Jaisheesh-2006_still-broken)
- Plan: [PLAN.md](PLAN.md). Rules: [AGENTS.md](AGENTS.md). Decisions and dead ends: [wiki/index.md](wiki/index.md)

## What the agents do

One Omega workflow runs per issue, and every step is checkpointed:

```
Scout ─► Reproducer ─► check_test ─► open_pr ─► sonar_gate ─► Examiner ─► Sceptic ─► Judge ─► publish ─► Clerk
             ▲                                                                         │
             └───────────────── one retry, with the reason the test was rejected ──────┘
```

| Role | Kind | Job |
|---|---|---|
| Scout | Code | Reads the issue, the version it reports and the time zones it names |
| Reproducer | Tirion | Writes one test that reproduces the report |
| Examiner | Code | Runs the test on the reported and today's versions, and finds the version that fixed it |
| Sceptic | Tirion, another model, read-only | Sees only the issue and the test, and can veto the test |
| Judge | Code | Applies the verdict rules |
| Clerk | Code | Writes the record and the log |
| Fixer | Tirion | The morning after: tries a small fix for a confirmed bug. A human merges it |
| Reporter | Tirion, read-only | Words the morning report. Code fills in every number |

**Code decides; the model judges.** Verdicts, version searches, bisects, gate checks and counts are tested code. A model only writes a test, reviews one, compares two reports, writes a fix or words the report.

**SonarQube is the referee.** A test counts only when the quality gate passes on its pull request and SonarQube finds no new issue in it. Our code reads that from the SonarQube API for the exact commit.

## Check it yourself

This needs no model and no keys, only Node 24 and npm:

```
npm ci
npm run prove -- 1272
```

`prove` reruns an issue's saved test on the reported version and on today's, and prints whether the verdict still holds. Add `--night-id <id>` to pick a night; otherwise it takes the issue's newest record.

The evidence is in `runs/`: the logs, one folder of records per night (`runs/ledger/<nightId>/`), the tests (`runs/proofs/<nightId>/`) and the audit chains. Every log line is hashed into a keyed chain, so an edited log no longer verifies:

```
npm run verify-log -- night-2026-12-20
```

`verify-log` needs our private `AUDIT_LOG_KEY`. Without it, you can compare against the chain's hash that each pull request on the fork carries in its description.

## Night 1

`night-2026-12-20` ran unattended for 6 h 23 min. It finished 145 issues (1 more failed and 1 was paused at the deadline) and cost $26.15.

We checked 30 issues by hand as an answer key. The agents are tuned on 15 of them (dev). The other 15 (holdout) are never used for tuning and are scored once, on night 2.

| Run | Dev score |
|---|---|
| Night 1 | 9 of 15 |
| Trial after night 1's fixes, without the SonarQube gate | 13 of 15 |

## Run a night

**You need:**
- Node 24, Git and PowerShell 7
- Tirion, signed in
- a clone of the dayjs fork next to this folder, named `dayjs-nightshift`, with `npm ci` run in it
- a `.env` file: copy `.env.example` and fill it in. It explains each variable

**The night:**

| Command | What it does |
|---|---|
| `npm run night -- --issues 929,933 --night-id <id>` | Checks the issues you name |
| `npm run night -- --backlog --hours 6.5 --night-id <id>` | Runs dev, holdout, then open issues, oldest first, until the deadline or the budget |
| `npm run night -- --backlog --after <earlier id> --hours 6.5 --night-id <id>` | A later night: rechecks what the earlier one could not reproduce, using why it failed, and skips what it settled |

- Add `--dry-run` to a backlog night to print its queue without running it.
- If a night stops, run the same command with the same `--night-id`. It continues from the last finished step.

**The morning after, in this order:**

| Command | What it does |
|---|---|
| `npm run duplicates -- --night-id <id>` | Finds still-broken reports of the same bug |
| `npm run fix -- --night-id <id>` | Tries to fix confirmed bugs, each in a pull request that waits for a human |
| `npm run bisect -- --night-id <id>` | Finds the commit that fixed each already-fixed issue |
| `npm run report -- --night-id <id> --words` | Writes the morning report to `reports/` and `docs/index.html` |

**For development:**
- `npm run verify` runs the linter, then the tests with coverage.
- `npm run record -- <issue> <testFile>` takes one hand-written test through the proof tools.

## How Omega is used

- **Checkpoints:** a killed night continues from its last finished step.
- **Workers:** each Tirion role runs as an Omega command worker, with a minimal environment and only `tirion.exe` allowed.
- **Memory:** what one night could not reproduce becomes an Omega operational lesson, and the next night uses it: a test stopped only by lint or a timeout is repaired, any other gets a different approach.
- **Audit chain:** Omega's hash chain makes the run log tamper-evident.

## Limits

- Verdicts come from tests a model wrote. The dev and holdout scores show how often they match our hand-checked answers.
- A time zone described only in words ("I'm in London") or as a part-hour offset is not found.
- A duplicate is found only when both reports have been confirmed as still broken.
- Some old dayjs commits can't be built or run. Those issues keep a version-level answer, and the report says why.

## Tools used

- **Tirion** wrote all the code and tests. The tests come from separate Tirion subagents that see only each function's contract. The exported sessions are in `docs/tirion-sessions/`.
- **Claude Code** was used for planning, research, review, drafting AGENTS.md and the hand-checked answer key in `eval/`.
- **ElevenLabs** is used for the demo video's voice.

## Issues we reported upstream

- **Omega:** [FileOmegaAuditLogStore.record() fails on Windows: directory fsync throws EPERM, so the anchor is never written and verifyChain() reports length_anchor_mismatch](https://github.com/future-agi/omega/issues/630) (future-agi/omega#630). Our workaround is `src/tools/audit_chain.js`: it writes the chain with Omega's own `makeEntry` and `makeAuditChainAnchor`, skipping the directory fsync, and `npm run verify-log` checks it with Omega's `verifyChain()`.

## Licence

MIT, see `LICENSE`.
