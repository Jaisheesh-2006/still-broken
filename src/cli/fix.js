import { existsSync } from 'node:fs';
import path from 'node:path';
import { isNightId } from '../tools/log.js';
import { runFixes } from '../workflow/fix_workflow.js';
import { readNightEnv } from '../workflow/night.js';
import { isEntryPoint } from './common.js';

const USAGE = 'usage: npm run fix -- --night-id <id> [--no-hook]';

/**
 * The `npm run fix` command: after a night, the Fixer tries each confirmed bug of that night (runFixes). Every fix PR
 * waits for a human; agents never merge fixes.
 * Arguments: --night-id <id> (required, at most 60 characters), --no-hook (the Fixer runs without hook_guard).
 * Environment: as readNightEnv, plus GITHUB_TOKEN and SONAR_TOKEN (required: a fix counts only through the gate) and
 * FIXER_MODEL (optional; default REPRODUCER_MODEL). The budget is NIGHT_BUDGET_USD.
 * @param {object} [input]
 * @param {string[]} [input.argv=process.argv.slice(2)]  @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {string} [input.root=process.cwd()]  @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]  @param {(line: string) => void} [input.printError=console.error]
 * @param {(file: string) => boolean} [input.exists=fs.existsSync]  @param {typeof runFixes} [input.run=runFixes]
 * @returns {Promise<{ exitCode: number, result: object|null }>}  exitCode 2 with result null (usage or errors printed)
 *   for bad arguments, a bad environment, or missing tokens ('error: the Fixer needs GITHUB_TOKEN and SONAR_TOKEN');
 *   else runFixes' exitCode and result.
 * @example await fixCommand({ argv: ['--night-id', 'night-2026-12-21'], env })  // → { exitCode: 0, result: { reason: 'done', ... } }
 */
export async function fixCommand(input = {}) {
  const {
    argv = process.argv.slice(2), env = process.env, root = process.cwd(), now = Date.now, print = console.log,
    printError = console.error, exists = existsSync, run = runFixes,
  } = input;
  const fail = (lines) => {
    for (const line of lines) printError(line);
    return { exitCode: 2, result: null };
  };
  let nightId = null;
  let hook = true;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--no-hook') hook = false;
    else if (argv[i] === '--night-id' && isNightId(argv[i + 1]) && argv[i + 1].length <= 60) {
      nightId = argv[i + 1];
      i += 1;
    } else return fail([USAGE, `bad argument ${argv[i]}`]);
  }
  if (nightId === null) return fail([USAGE, '--night-id is required']);
  const read = readNightEnv(env, { root: path.resolve(root), exists });
  if (!read.ok) return fail(read.errors.map((e) => `error: ${e}`));
  if (!read.config.token || !read.config.sonarToken) return fail(['error: the Fixer needs GITHUB_TOKEN and SONAR_TOKEN']);
  const result = await run({
    nightId, budgetUsd: read.nightBudgetUsd, auditKey: read.auditKey, now, print,
    config: { ...read.config, gate: true, guardHook: hook, ...(env.FIXER_MODEL?.trim() ? { fixerModel: env.FIXER_MODEL.trim() } : {}) },
  });
  return { exitCode: result.exitCode, result };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await fixCommand();
  process.exitCode = exitCode;
}
