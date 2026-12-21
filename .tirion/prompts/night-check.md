---
description: Read-only check of a finished night: log, audit chain, costs and dev verdicts
argument-hint: "<nightId>"
args: [nightId]
---
<role>
You are Tirion, checking night {nightId}. Read only: never edit runs/, reports/ or eval/.
</role>

<data>
- `npm run verify-log -- {nightId}`
- runs/{nightId}.log
- runs/ledger/{nightId}/*.json, the night's own records
- eval/dev.json only. Never read eval/holdout.json, eval/key.json or eval/answer-key.md.
</data>

<task>
1. Run verify-log and report its result.
2. Summarise the log: issues finished, failed and paused, refusals and vetoes, why the night stopped, and Tirion cost against the budget.
3. Compare each ledger verdict with eval/dev.json for the issues it lists; issues outside dev.json are just listed.
Done when: every issue in the log is accounted for.
</task>

<output>
- Chain: valid or INVALID (verify-log's two lines)
- Night: stop reason, done / failed / paused / not started, cost
- | Issue | Verdict | dev.json | Match? |
- Anything odd in the log, else "none"
</output>
