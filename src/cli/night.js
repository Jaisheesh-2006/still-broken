import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { holdoutIssues } from '../report/score.js';
import { fetchIssues } from '../tools/fetch_issues.js';
import { npmVersions } from '../tools/install_version.js';
import { pickCandidates } from '../tools/pick_candidates.js';
import { backlogIssues, defaultNightId, parseNightArgs, readDevIssues, readNightEnv, runNight } from '../workflow/night.js';
import { isEntryPoint, projectDirs } from './common.js';

const USAGE = 'usage: npm run night -- (--issues 929,933 | --dev | --backlog) [--hours 2] [--night-id <id>] [--no-gate] [--no-hook]';

/**
 * The `npm run night` command: parses the arguments, reads the environment (readNightEnv), takes the issue numbers,
 * and runs the night (runNight).
 *
 * Issues: --issues as given; --dev ONLY the issue numbers of `<root>/eval/dev.json`; --backlog backlogIssues({ dev
 * numbers, holdout numbers (score.js's holdoutIssues: numbers only, no verdict), the open dayjs issues of
 * fetchIssues({ token, fetch, cacheDir }), npm: npmVersions({ fetch, cacheDir }), pickCandidates }), printing one line
 * 'backlog: <dev> dev, <holdout> holdout, <open> open issues (<dropped> dropped by pick_candidates)'.
 * Config: readNightEnv's config plus gate (true unless --no-gate) and guardHook (true unless --no-hook). With the gate
 * on, GITHUB_TOKEN and SONAR_TOKEN must be set ('error: the SonarQube gate needs GITHUB_TOKEN and SONAR_TOKEN (or pass
 * --no-gate)'). maxRequests: NIGHT_MAX_REQUESTS.
 *
 * @param {object} [input]
 * @param {string[]} [input.argv=process.argv.slice(2)]
 * @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {string} [input.root=process.cwd()]
 * @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]
 * @param {(line: string) => void} [input.printError=console.error]
 * @param {(file: string) => Promise<string>} [input.readText]  Reads eval/dev.json and eval/holdout.json; default fs
 *   readFile as UTF-8.
 * @param {(file: string) => boolean} [input.exists=fs.existsSync]  Checks TIRION_EXE.
 * @param {typeof runNight} [input.run=runNight]
 * @param {{ fetchIssues?: Function, npmVersions?: Function, fetch?: typeof fetch }} [input.backlogDeps]  Replacements
 *   for --backlog (tests pass fakes; default the real ones and globalThis.fetch).
 * @returns {Promise<{ exitCode: number, result: object|null }>}
 *   exitCode 2 with result null (and the usage or the errors printed by printError, one per line) when: the arguments
 *   don't parse; eval/dev.json (or, with --backlog, eval/holdout.json) can't be read or has no valid issue numbers;
 *   the open issues can't be read with --backlog ('error: cannot read the open issues: <message>', or their outcome
 *   'rate_limited'); the environment fails readNightEnv or the gate's tokens are missing. Otherwise the night's
 *   exitCode (0, 1 or 2) and runNight's result. nightId = --night-id, else defaultNightId(now()).
 * @example await nightCommand({ argv: ['--issues', '929', '--hours', '2'], env })  // → { exitCode: 0, result: { reason: 'done', ... } }
 * @example await nightCommand({ argv: ['--backlog', '--hours', '6.5'], env })  // dev, holdout, then open issues until the deadline
 * @example await nightCommand({ argv: [] })  // prints the usage → { exitCode: 2, result: null }
 */
export async function nightCommand(input = {}) {
  const {
    argv = process.argv.slice(2), env = process.env, root = process.cwd(), now = Date.now, print = console.log,
    printError = console.error, readText = (file) => readFile(file, 'utf8'), exists = existsSync, run = runNight,
    backlogDeps = {},
  } = input;
  const fail = (lines) => {
    for (const line of lines) printError(line);
    return { exitCode: 2, result: null };
  };
  const parsed = parseNightArgs(argv);
  if (!parsed.ok) return fail([USAGE, parsed.error]);
  const { options } = parsed;
  const absRoot = path.resolve(root);
  const read = readNightEnv(env, { root: absRoot, exists });
  if (!read.ok) return fail(read.errors.map((e) => `error: ${e}`));
  if (options.gate && (!read.config.token || !read.config.sonarToken)) {
    return fail(['error: the SonarQube gate needs GITHUB_TOKEN and SONAR_TOKEN (or pass --no-gate)']);
  }
  let issues = options.issues;
  if (options.dev || options.backlog) {
    try {
      issues = readDevIssues(await readText(path.join(absRoot, 'eval', 'dev.json')));
    } catch (error) {
      return fail([`error: cannot read issue numbers from eval/dev.json: ${error.message}`]);
    }
    if (issues.length === 0) return fail(['error: eval/dev.json lists no issues']);
  }
  if (options.backlog) {
    const fetchFn = backlogDeps.fetch ?? globalThis.fetch;
    const { cacheDir } = projectDirs(absRoot);
    let holdout;
    try {
      holdout = await holdoutIssues({ root: absRoot, readText });
    } catch (error) {
      return fail([`error: cannot read issue numbers from eval/holdout.json: ${error.message}`]);
    }
    let open;
    let npm;
    try {
      open = await (backlogDeps.fetchIssues ?? fetchIssues)({ token: read.config.token, fetch: fetchFn, cacheDir, now });
      npm = await (backlogDeps.npmVersions ?? npmVersions)({ fetch: fetchFn, cacheDir, now });
    } catch (error) {
      return fail([`error: cannot read the open issues: ${error.message}`]);
    }
    if (open.outcome === 'rate_limited') return fail(['error: cannot read the open issues: rate_limited']);
    const backlog = backlogIssues({ devIssues: issues, holdoutIssues: holdout, openIssues: open.issues, npm, pickCandidates });
    print(`backlog: ${backlog.dev} dev, ${backlog.holdout} holdout, ${backlog.open} open issues (${backlog.dropped} dropped by pick_candidates)`);
    issues = backlog.issues;
  }
  const result = await run({
    issues, hours: options.hours, nightId: options.nightId ?? defaultNightId(now()),
    config: { ...read.config, gate: options.gate, guardHook: options.hook }, nightBudgetUsd: read.nightBudgetUsd,
    maxRequests: read.maxRequests, auditKey: read.auditKey, now, print,
  });
  return { exitCode: result.exitCode, result };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await nightCommand();
  process.exitCode = exitCode;
}
