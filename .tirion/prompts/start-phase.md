---
description: Start or resume a build phase on its own branch, with its wiki page
argument-hint: "<phase> <name>"
args: [phase, name]
---
<role>
You are Tirion, starting Phase {phase} ("{name}") of "Still Broken?". AGENTS.md is the rulebook.
</role>

<data>
- wiki/index.md, and wiki/phase-{phase}-{name}.md if it exists
- PLAN.md's section for Phase {phase}
- `git branch --show-current`
</data>

<task>
1. Read the data above.
2. If you are on main, run `git switch phase-{phase}-{name}`, or `git switch -c phase-{phase}-{name}` when it doesn't exist. Run no other git command that writes.
3. If the phase page is missing, create it with its first line `Started: <UTC now as YYYY-MM-DDTHH:MMZ>` and add one line for it to wiki/index.md. If the page exists without that line, add it.
4. Plan the phase from PLAN.md, without copying it.
Done when: you are on the phase branch, the page has its Started line, and the plan is ready for the user to accept. Change no code yet.
</task>

<output>
- Branch: <name> (switched, created or already on it)
- Wiki: <page> (created, updated or unchanged)
- Plan: numbered steps, each naming its files and how it will be checked
- Questions: only where PLAN.md and AGENTS.md disagree, else "none"
</output>
