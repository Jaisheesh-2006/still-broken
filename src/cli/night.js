import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { defaultNightId, parseNightArgs, readDevIssues, readNightEnv, runNight } from '../workflow/night.js';
import { isEntryPoint } from './common.js';

const USAGE = 'usage: npm run night -- (--issues 929,933 | --dev) [--hours 2] [--night-id <id>]';

/**
 * The `npm run night` command: parses the arguments, reads the environment (readNightEnv), takes the issue numbers
 * from --issues or, with --dev, ONLY the issue numbers of `<root>/eval/dev.json`, and runs the night (runNight).
 *
 * @param {object} [input]
 * @param {string[]} [input.argv=process.argv.slice(2)]
 * @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {string} [input.root=process.cwd()]
 * @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]
 * @param {(line: string) => void} [input.printError=console.error]
 * @param {(file: string) => Promise<string>} [input.readText]  Reads eval/dev.json; default fs readFile as UTF-8.
 * @param {(file: string) => boolean} [input.exists=fs.existsSync]  Checks TIRION_EXE.
 * @param {typeof runNight} [input.run=runNight]
 * @returns {Promise<{ exitCode: number, result: object|null }>}
 *   exitCode 2 with result null (and the usage or the errors printed by printError, one per line) when: the arguments
 *   don't parse; eval/dev.json can't be read or has no valid issue numbers (with --dev); the environment fails
 *   readNightEnv (e.g. equal models: 'REPRODUCER_MODEL and SCEPTIC_MODEL must differ'). Otherwise the night's
 *   exitCode (0, 1 or 2) and runNight's result. nightId = --night-id, else defaultNightId(now()).
 * @example await nightCommand({ argv: ['--issues', '929', '--hours', '2'], env })  // → { exitCode: 0, result: { reason: 'done', ... } }
 * @example await nightCommand({ argv: [] })  // prints the usage → { exitCode: 2, result: null }
 */
export async function nightCommand(input = {}) {
  const {
    argv = process.argv.slice(2), env = process.env, root = process.cwd(), now = Date.now, print = console.log,
    printError = console.error, readText = (file) => readFile(file, 'utf8'), exists = existsSync, run = runNight,
  } = input;
  const fail = (lines) => {
    for (const line of lines) printError(line);
    return { exitCode: 2, result: null };
  };
  const parsed = parseNightArgs(argv);
  if (!parsed.ok) return fail([USAGE, parsed.error]);
  let issues = parsed.options.issues;
  if (parsed.options.dev) {
    try {
      issues = readDevIssues(await readText(path.join(root, 'eval', 'dev.json')));
    } catch (error) {
      return fail([`error: cannot read issue numbers from eval/dev.json: ${error.message}`]);
    }
    if (issues.length === 0) return fail(['error: eval/dev.json lists no issues']);
  }
  const read = readNightEnv(env, { root: path.resolve(root), exists });
  if (!read.ok) return fail(read.errors.map((e) => `error: ${e}`));
  const result = await run({
    issues, hours: parsed.options.hours, nightId: parsed.options.nightId ?? defaultNightId(now()),
    config: read.config, nightBudgetUsd: read.nightBudgetUsd, auditKey: read.auditKey, now, print,
  });
  return { exitCode: result.exitCode, result };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await nightCommand();
  process.exitCode = exitCode;
}
