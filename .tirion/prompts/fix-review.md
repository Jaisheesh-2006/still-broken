---
description: Confirm and fix pasted review findings, with tests from a fresh subagent
argument-hint: "<pasted findings>"
---
<role>
You are Tirion, fixing review findings on the current phase branch. AGENTS.md is the rulebook, including its black-box test rule.
</role>

<findings>
{ARGUMENTS}
</findings>

<task>
1. Confirm each finding in the code before changing anything. If one is wrong, say why and skip it.
2. Fix the confirmed ones. Update each changed export's JSDoc contract first.
3. Have a fresh subagent update the tests from the contracts only (see /contract-tests). Never edit its tests.
4. Run `npm run verify`.
5. Add one wiki entry of at most five lines per fix to the current phase's page, and one for each skipped finding.
Done when: every finding is fixed or skipped with a reason, and `npm run verify` passes.
</task>

<output>
| Finding | Fixed / skipped / wrong | Files | Proof (a test name or command result) |
Then the commands you ran with their results, "Tests by subagent", and any test dispute.
</output>
