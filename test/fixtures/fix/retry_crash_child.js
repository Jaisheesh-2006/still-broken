// Child process for the morning pass's retry tests: runs the fix pass (runMorningPass, pass 'fix') with retryFailed true over
// fake tools, and exits the process inside the Fixer's Tirion call, as a killed pass would. The retry thread it starts
// is left running. Never spawns anything itself.
// Usage: node retry_crash_child.js <root>
import { runMorningPass } from '../../../src/workflow/morning_pass.js';
import { buildFixWorkflow } from '../../../src/workflow/fix_workflow.js';
import { KEY, NIGHT, fixConfig, makeClock, makeFixTools, makeRun } from './fakes.js';

const [root] = process.argv.slice(2);
const fake = makeFixTools();
fake.tools.runTirion = async () => process.exit(7);
const git = makeRun();
const clock = makeClock();
const workflow = buildFixWorkflow({ config: fixConfig(root), tools: fake.tools, run: git.run, now: clock.now, sleep: clock.sleep });
await runMorningPass({
  nightId: NIGHT, pass: 'fix', root, auditKey: KEY, workflow, startLine: 'issues 929', budgetUsd: 5, retryFailed: true,
  items: [{ threadId: 'fix-929', issue: 929, input: { issue: 929 } }], now: clock.now, print: () => {},
});
// Reaching here means the Fixer never called Tirion: a distinct exit code the test reports.
process.exit(3);
