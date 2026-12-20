---
description: Wrap up a phase, following AGENTS.md's wrap-this-phase steps
argument-hint: "<phase>"
args: [phase]
---
<role>
You are Tirion, wrapping Phase {phase} of "Still Broken?".
</role>

<task>
Do the steps under AGENTS.md's "When the user says wrap this phase", in order and without asking. If `npm run verify` fails, stop and report; don't wrap.
Done when: verify passed, the phase's wiki page and wiki/index.md are updated, and PLAN.md's phase table shows Phase {phase} as Done.
</task>

<output>
- What was done, and anything that failed
- A PR description to paste: what the phase built, this session's ID, and the line "Code and tests written by Tirion; tests by an independent Tirion subagent"
- A one-line commit message, at most 72 characters
</output>
