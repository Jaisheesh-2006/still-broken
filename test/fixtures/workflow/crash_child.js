// Child process for the restart tests: runs one issue's workflow on a SQLite checkpoint store, with fake tools, and
// exits the process in the middle of the Reproducer step, as a killed night would. Never spawns anything itself.
// Usage: node crash_child.js <root> <dbFile> <issue>
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createOmega, createWorkflowCheckpointer, SqliteWorkflowRunStore } from '@future-agi/omega-core';
import { buildIssueWorkflow, threadIdFor } from '../../../src/workflow/issue_workflow.js';
import { baseConfig, makeTools } from './fakes.js';

const [root, dbFile, issueText] = process.argv.slice(2);
const issue = Number(issueText);
const { tools } = makeTools({
  reproducer: [{ kind: 'good', before: () => process.exit(7) }],
});
mkdirSync(path.dirname(dbFile), { recursive: true });
const store = await SqliteWorkflowRunStore.open(dbFile);
const checkpointer = createWorkflowCheckpointer({ store, durability: 'sync' });
const app = createOmega({ journal: false });
const built = buildIssueWorkflow({ config: baseConfig(root), tools });
await app.runWorkflow(built, { issue }, { threadId: threadIdFor(issue), checkpointer });
// Reaching here means the Reproducer never ran: a distinct exit code the test reports.
process.exit(3);
