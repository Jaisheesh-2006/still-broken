import { existsSync } from 'node:fs';
import path from 'node:path';
import { isNightId } from '../tools/log.js';
import { MAX_BISECT_NIGHT_ID, runBisects } from '../workflow/bisect_pass.js';
import { readNightEnv } from '../workflow/night.js';
import { isEntryPoint } from './common.js';

const USAGE = 'usage: npm run bisect -- --night-id <id>';

/**
 * The `npm run bisect` command: the morning after a night, finds the commit that fixed each of its already-fixed issues
 * (runBisects). It calls no model and uses no network.
 * Arguments: --night-id <id> (required, at most MAX_BISECT_NIGHT_ID (57) characters). Environment: as readNightEnv; no token is
 * needed.
 * @param {object} [input]
 * @param {string[]} [input.argv=process.argv.slice(2)]  @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {string} [input.root=process.cwd()]  @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]  @param {(line: string) => void} [input.printError=console.error]
 * @param {(file: string) => boolean} [input.exists=fs.existsSync]  @param {typeof runBisects} [input.run=runBisects]
 * @returns {Promise<{ exitCode: number, result: object|null }>}  exitCode 2 with result null for bad arguments (the usage and
 *   'bad argument <arg>' or '--night-id is required' printed) or a bad environment (one 'error: ...' line each); else runBisects'
 *   exitCode and result.
 * @example await bisectCommand({ argv: ['--night-id', 'night-2026-12-21'], env })  // → { exitCode: 0, result: { reason: 'done', ... } }
 */
export async function bisectCommand(input = {}) {
  const {
    argv = process.argv.slice(2), env = process.env, root = process.cwd(), now = Date.now, print = console.log,
    printError = console.error, exists = existsSync, run = runBisects,
  } = input;
  const fail = (lines) => {
    for (const line of lines) printError(line);
    return { exitCode: 2, result: null };
  };
  let nightId = null;
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (argv[i] !== '--night-id' || !isNightId(value) || value.length > MAX_BISECT_NIGHT_ID) return fail([USAGE, `bad argument ${argv[i]}`]);
    nightId = value;
  }
  if (nightId === null) return fail([USAGE, '--night-id is required']);
  const read = readNightEnv(env, { root: path.resolve(root), exists });
  if (!read.ok) return fail(read.errors.map((e) => `error: ${e}`));
  const result = await run({ nightId, auditKey: read.auditKey, now, print, config: read.config });
  return { exitCode: result.exitCode, result };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await bisectCommand();
  process.exitCode = exitCode;
}
