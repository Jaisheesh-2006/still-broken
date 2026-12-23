import { existsSync } from 'node:fs';
import path from 'node:path';
import { isNightId } from '../tools/log.js';
import { MAX_DUP_NIGHT_ID, runDuplicates } from '../workflow/duplicate_pass.js';
import { readNightEnv } from '../workflow/night.js';
import { isEntryPoint } from './common.js';

const USAGE = 'usage: npm run duplicates -- --night-id <id>';

/**
 * The `npm run duplicates` command: the morning after a night, checks which of its still-broken issues are the same bug as an
 * older one (runDuplicates). Nothing is posted anywhere; only the night's records change.
 * Arguments: --night-id <id> (required, at most MAX_DUP_NIGHT_ID (50) characters). Environment: as readNightEnv, plus
 * GITHUB_TOKEN (required: it reads two GitHub pages per issue). The budget is NIGHT_BUDGET_USD.
 * @param {object} [input]
 * @param {string[]} [input.argv=process.argv.slice(2)]  @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {string} [input.root=process.cwd()]  @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]  @param {(line: string) => void} [input.printError=console.error]
 * @param {(file: string) => boolean} [input.exists=fs.existsSync]  @param {typeof runDuplicates} [input.run=runDuplicates]
 * @returns {Promise<{ exitCode: number, result: object|null }>}  exitCode 2 with result null for bad arguments (the usage and
 *   'bad argument <arg>' or '--night-id is required' printed), a bad environment (one 'error: ...' line each) or a missing token
 *   ('error: the duplicate check needs GITHUB_TOKEN'); else runDuplicates' exitCode and result.
 * @example await duplicatesCommand({ argv: ['--night-id', 'night-2026-12-20'], env })  // → { exitCode: 0, result: { reason: 'done', ... } }
 */
export async function duplicatesCommand(input = {}) {
  const {
    argv = process.argv.slice(2), env = process.env, root = process.cwd(), now = Date.now, print = console.log,
    printError = console.error, exists = existsSync, run = runDuplicates,
  } = input;
  const fail = (lines) => {
    for (const line of lines) printError(line);
    return { exitCode: 2, result: null };
  };
  let nightId = null;
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (argv[i] !== '--night-id' || !isNightId(value) || value.length > MAX_DUP_NIGHT_ID) return fail([USAGE, `bad argument ${argv[i]}`]);
    nightId = value;
  }
  if (nightId === null) return fail([USAGE, '--night-id is required']);
  const read = readNightEnv(env, { root: path.resolve(root), exists });
  if (!read.ok) return fail(read.errors.map((e) => `error: ${e}`));
  if (!read.config.token) return fail(['error: the duplicate check needs GITHUB_TOKEN']);
  const result = await run({ nightId, budgetUsd: read.nightBudgetUsd, auditKey: read.auditKey, now, print, config: read.config });
  return { exitCode: result.exitCode, result };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await duplicatesCommand();
  process.exitCode = exitCode;
}
