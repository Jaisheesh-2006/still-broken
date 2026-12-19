Started: 2026-12-19T07:36Z
# Phase 1: Fork and proof tools

Scope: [PLAN.md Phase 1](../PLAN.md#phase-1--fork-and-proof-tools-sat-19), in two parts: [1a, the fork](../PLAN.md#1a-the-fork-jaisheesh-2006dayjs-nightshift-doing-now) and [1b, the proof tools](../PLAN.md#1b-proof-tools-srctools-each-with-unit-tests). Start time is the fork's SonarQube import (PLAN.md 1a).

## Decisions

- 2026-12-19. **The red DST test was a real dayjs bug, fixed in code, not in the environment.** `d.tz()` guessed the offset from today's date, so ambiguous fall-back times flipped with the season.
  Fix: guess from the offset a day earlier, in the fork's `src/plugin/timezone/index.js`, plus a regression test. Rejected: blaming Node/ICU (PLAN.md's first guess), skipping or deleting the test.
  Result: PR #1 (`ci/sonarqube` → fork `dev`, commit `806221f`) passed CI and the SonarQube gate, 100% coverage on new code.

## Surprises and dead ends

- Windows trap: dayjs's `lint` script and its pre-commit hook fail under cmd.exe (`'.' is not recognized`). Commit with `npm_config_script_shell` set to Git Bash's `bash.exe`.
- GitHub's new-PR page on the fork defaults the base to `iamkun/dayjs`. Always set the base to `Jaisheesh-2006/dayjs-nightshift:dev` before creating the PR.
