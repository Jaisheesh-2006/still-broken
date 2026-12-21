import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { holdoutIssues } from '../report/score.js';
import { fetchIssues } from '../tools/fetch_issues.js';
import { npmVersions } from '../tools/install_version.js';
import { listRecords, nightLedgerDir } from '../tools/ledger.js';
import { lessonsFileFor, saveLessons } from '../tools/lessons.js';
import { pickCandidates } from '../tools/pick_candidates.js';
import { backlogIssues, defaultNightId, parseNightArgs, readDevIssues, readNightEnv, runNight } from '../workflow/night.js';
import { isEntryPoint, projectDirs } from './common.js';

const USAGE = 'usage: npm run night -- (--issues 929,933 | --dev | --backlog [--after <id>] [--dry-run]) [--hours 2] [--night-id <id>] [--no-gate] [--no-hook]';

/**
 * The `npm run night` command: parses the arguments, reads the environment (readNightEnv), takes the issue numbers,
 * and runs the night (runNight).
 *
 * Issues: --issues as given; --dev ONLY the issue numbers of `<root>/eval/dev.json`; --backlog backlogIssues({ dev
 * numbers, holdout numbers (score.js's holdoutIssues: numbers only, no verdict), the open dayjs issues of
 * fetchIssues({ token, fetch, cacheDir }), npm: npmVersions({ fetch, cacheDir }), pickCandidates }), printing one line
 * 'backlog: <dev> dev, <holdout> holdout, <open> open issues (<dropped> dropped by pick_candidates)'.
 * With --after <id> (night 2 after night 1): the records of that night's ledger folder (listRecords({ dir:
 * nightLedgerDir(<root>/runs/ledger, id) })) give backlogIssues' after: recheck = the issues with verdict
 * 'could_not_reproduce', without dev and holdout issues; settled = every issue with a record. Then saveLessons({ file:
 * lessonsFileFor(root), nightId: id, records, exclude: dev and holdout numbers, now }) saves why each recheck failed, so the
 * night tries a different approach; dev and holdout issues never get a lesson. The line printed is then 'backlog: <dev>
 * dev, <holdout> holdout, <recheck> rechecks, <open> open issues (<dropped> dropped by pick_candidates, <settled> settled
 * by <id>)', followed by 'lessons: <saved> saved, <already> already there (none for dev and holdout issues)'.
 * With --dry-run (the same environment is needed): the same reading, lesson saving and printing, then 'dry run: <n> issues queued, nothing was run'; run is
 * not called, and the result is { exitCode: 0, result: null }.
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
 * @param {{ fetchIssues?: Function, npmVersions?: Function, fetch?: typeof fetch, listRecords?: Function, saveLessons?: Function }}
 *   [input.backlogDeps]  Replacements for --backlog (tests pass fakes; default the real ones and globalThis.fetch).
 * @returns {Promise<{ exitCode: number, result: object|null }>}
 *   exitCode 2 with result null (and the usage or the errors printed by printError, one per line) when: the arguments
 *   don't parse; --after names this night, also when --night-id is left out and today's default id is that night ('error:
 *   --after must name another night than this one (<id>)'); eval/dev.json (or, with --backlog, eval/holdout.json) can't be read or has no valid issue numbers;
 *   the open issues can't be read with --backlog ('error: cannot read the open issues: <message>', or their outcome
 *   'rate_limited'); --after names a night without records ('error: no ledger records for night <id>') or its lessons can't
 *   be saved ('error: cannot save the lessons of night <id>: <message>'); the environment fails readNightEnv or the gate's tokens are missing. Otherwise the night's
 *   exitCode (0, 1 or 2) and runNight's result. nightId = --night-id, else defaultNightId(now()).
 * @example await nightCommand({ argv: ['--issues', '929', '--hours', '2'], env })  // → { exitCode: 0, result: { reason: 'done', ... } }
 * @example await nightCommand({ argv: ['--backlog', '--hours', '6.5'], env })  // dev, holdout, then open issues until the deadline
 * @example await nightCommand({ argv: ['--backlog', '--after', 'night-2026-12-20', '--dry-run'], env })  // → { exitCode: 0, result: null }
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
  const nightId = options.nightId ?? defaultNightId(now());
  if (options.after === nightId) return fail([`error: --after must name another night than this one (${nightId})`]);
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
    const { cacheDir, ledgerDir } = projectDirs(absRoot);
    const { after } = options;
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
    const keyed = [...new Set([...issues, ...holdout])];
    const earlier = after === null ? [] : await (backlogDeps.listRecords ?? listRecords)({ dir: nightLedgerDir(ledgerDir, after) });
    if (after !== null && earlier.length === 0) return fail([`error: no ledger records for night ${after}`]);
    const recheck = earlier.filter((r) => r.verdict === 'could_not_reproduce' && !keyed.includes(r.issue)).map((r) => r.issue);
    const backlog = backlogIssues({
      devIssues: issues, holdoutIssues: holdout, openIssues: open.issues, npm, pickCandidates,
      after: after === null ? null : { recheck, settled: earlier.map((r) => r.issue) },
    });
    const rechecks = after === null ? '' : `${backlog.recheck} rechecks, `;
    const settled = after === null ? '' : `, ${backlog.settled} settled by ${after}`;
    print(`backlog: ${backlog.dev} dev, ${backlog.holdout} holdout, ${rechecks}${backlog.open} open issues `
      + `(${backlog.dropped} dropped by pick_candidates${settled})`);
    if (after !== null) {
      try {
        const lessons = await (backlogDeps.saveLessons ?? saveLessons)({
          file: lessonsFileFor(absRoot), nightId: after, records: earlier, exclude: keyed, now,
        });
        print(`lessons: ${lessons.saved.length} saved, ${lessons.already.length} already there (none for dev and holdout issues)`);
      } catch (error) {
        return fail([`error: cannot save the lessons of night ${after}: ${error.message}`]);
      }
    }
    issues = backlog.issues;
    if (options.dryRun) {
      print(`dry run: ${issues.length} issues queued, nothing was run`);
      return { exitCode: 0, result: null };
    }
  }
  const result = await run({
    issues, hours: options.hours, nightId,
    config: { ...read.config, gate: options.gate, guardHook: options.hook }, nightBudgetUsd: read.nightBudgetUsd,
    maxRequests: read.maxRequests, auditKey: read.auditKey, now, print,
  });
  return { exitCode: result.exitCode, result };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await nightCommand();
  process.exitCode = exitCode;
}
