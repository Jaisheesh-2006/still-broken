import { runBisectStep } from '../tools/bisect_commit.js';
import { isEntryPoint } from './common.js';

// Started by `git bisect run` for every commit, in the bisect's worktree; see runBisectStep.
if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await runBisectStep({ argv: process.argv.slice(2), cwd: process.cwd() });
  process.exitCode = exitCode;
}
