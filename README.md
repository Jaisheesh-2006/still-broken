# Still Broken?

Every open-source project has a pile of old bug reports nobody has time to recheck. Still Broken? is a small team of agents that works through old [dayjs](https://github.com/iamkun/dayjs) bug reports overnight and, for each one, comes back with proof: a failing test that shows it is still broken, or the exact version and commit that fixed it. It also spots duplicates and says honestly when a report could not be reproduced.

It runs on Omega (`@future-agi/omega-core`) for orchestration and checkpoints, calls every model through Tirion, and gates every test and fix with SonarQube Cloud. It works only on our dayjs fork and never posts to the real project.

Status: Phase 0 (project skeleton). See `PLAN.md` for the plan and `AGENTS.md` for the rules.

## Commands

- Install: `npm ci`
- Verify: `npm run verify` (lint, then tests with coverage)

## Tools used

Built with Tirion. Claude Code was used for planning, research, review, drafting AGENTS.md and the hand-checked answer key in eval/.

## Licence

MIT, see `LICENSE`.
