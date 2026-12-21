// Child process for the restart tests: runs the duplicate pass with fake tools and exits the process inside dup_clerk, just
// 'before' or 'after' it writes the newer issue's record, as a killed pass would. Never spawns anything itself.
// Usage: node crash_child.js <root> <before|after>
import { runDuplicates } from '../../../src/workflow/duplicate_pass.js';
import { NOW } from '../workflow/fakes.js';
import { KEY, NIGHT, dupConfig, makeDupTools } from './fakes.js';

const [root, when] = process.argv.slice(2);
const { tools } = makeDupTools();
const write = tools.updateRecord;
tools.updateRecord = async (input) => {
  if (when === 'after') await write(input);
  process.exit(7);
};
await runDuplicates({ nightId: NIGHT, config: dupConfig(root), budgetUsd: 5, auditKey: KEY, now: () => NOW, print: () => {}, deps: { tools } });
// Reaching here means dup_clerk never wrote: a distinct exit code the test reports.
process.exit(3);
