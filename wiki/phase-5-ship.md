Started: 2026-12-23T12:15Z
# Phase 5: ship

Scope: [PLAN.md Phase 5](../PLAN.md#phase-5--ship-wed-23). The README, the final checks and the submission checklist.

## Decisions

- 2026-12-23. **The README gets a "Why this matters" section before "Results", and every number in it was read at its source.** Why: judges score real-team usefulness, and other projects' own reports show the problem: Next.js (543 of 1,462 closed issues already fixed), Bootstrap, OpenSSL and the MSR 2014 non-reproducible-bugs paper.
  The live GitHub counts (dayjs 987 open, 310 over 5 years) carry their date, 2026-12-23 11:22 to 11:24 UTC. Numbers seen only in a search summary were left out (the stale-bot study's percentages, react's counts).
  Rejected: saying we are the first or the only ones; Next.js and Bootstrap already use agents for this. Files: `README.md`.
- 2026-12-23. **`npm run verify` before submission: passes.** Lint clean, 4083 of 4084 tests (1 skipped in the sandbox), `src/` 99.36% lines, 94.27% branches, 99.04% functions. Run alone; nothing else was running.
- 2026-12-23. **Secrets scan: clean, run by Claude on a clean copy.** `git archive HEAD` plus the uncommitted README and wiki changes, copied to a temporary folder and scanned with `tirion secrets scan --untracked`: 1,290 of 1,290 files, 1,265 text files scanned, 25 binary files skipped, no actionable findings, exit 0.
- 2026-12-23. **Submission checklist: 7 items ticked, each checked in this session.** Still open: the video (and the report shown in it), this session's export, the `tirion savings --export-html` cost report in `reports/`, the feedback form, the Omega star, the posts and the submission.

## Surprises and dead ends

- 2026-12-23. **Dead end: `tirion secrets scan` in the repo reads 0 files** (`index_snapshot_unsupported`, "no tracked files", exit 1), although `git ls-files` works. Its suggested `--untracked` also crawls the gitignored `.cache/`, and was still running after 10 minutes. Workaround: scan a clean copy made with `git archive HEAD`, as above.
- 2026-12-23. `tirion` is not on PATH in Tirion's own sandboxed PowerShell. Call it by full path: `$env:LOCALAPPDATA\Programs\tirion\tirion.exe`.
- 2026-12-23. Coverage came out at 99.36% lines and 94.27% branches, against 99.38% and 94.31% in the README session's earlier run. `src/` and `test/` have no uncommitted changes; the cause wasn't checked. Both are well above the 80% floor.
