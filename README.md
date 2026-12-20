# Still Broken?

Every open-source project has a pile of old bug reports nobody has time to recheck. Still Broken? is a small team of agents that works through old [dayjs](https://github.com/iamkun/dayjs) bug reports overnight and, for each one, comes back with proof: a failing test that shows it is still broken, or the exact version and commit that fixed it. It also spots duplicates and says honestly when a report could not be reproduced.

It runs on Omega (`@future-agi/omega-core`) for orchestration and checkpoints, calls every model through Tirion, and gates every test and fix with SonarQube Cloud. It works only on our dayjs fork and never posts to the real project.

Status: Phases 1 and 2 done: the proof tools (`npm run record`, `npm run prove`) and the Omega pipeline (`npm run night`, `npm run verify-log`). Phase 3, SonarQube-gated PRs and the morning report, is next. See `PLAN.md` for the plan and `AGENTS.md` for the rules.

## Commands

- Install: `npm ci`
- Verify: `npm run verify` (lint, then tests with coverage)
- Record one issue by hand: `npm run record -- <issue> <testFile> [--tz <zone>]`
- Re-check a recorded verdict (no model, no keys; installs dayjs from npm): `npm run prove -- <issue>`

## Tools used

Built with Tirion. Claude Code was used for planning, research, review, drafting AGENTS.md and the hand-checked answer key in eval/.

## Issues we reported upstream

- **Omega:** [FileOmegaAuditLogStore.record() fails on Windows: directory fsync throws EPERM, so the anchor is never written and verifyChain() reports length_anchor_mismatch](https://github.com/future-agi/omega/issues/630) (future-agi/omega#630). Our workaround is `src/tools/audit_chain.js`: it writes the chain with Omega's own `makeEntry` and `makeAuditChainAnchor`, skipping the directory fsync, and `npm run verify-log` checks it with Omega's `verifyChain()`.

## Licence

MIT, see `LICENSE`.
