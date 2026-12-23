import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { SqliteWorkflowRunStore, createOmega, createWorkflowCheckpointer } from '@future-agi/omega-core';
import { projectDirs } from '../cli/common.js';
import { auditDir } from '../cli/verify_log.js';
import { auditKey, openAuditChain, takeLock } from '../tools/audit_chain.js';
import { killLeftovers } from '../tools/kill_leftovers.js';
import { chainFingerprints, planLogRecovery } from '../tools/log_chain.js';
import { appendLog, isNightId } from '../tools/log.js';
import { budgetStop, requestsFromLog, requestsIn } from '../tools/budget.js';
import { DEFAULT_WORK_ROOT, resetWorktree } from '../tools/worktree.js';
import { createNightLog, createStepEventHandler } from './events.js';
import { buildIssueWorkflow, drainHeadroomMs, threadIdFor } from './issue_workflow.js';

/** The Tirion command-line pattern leftover night processes are found by (never by image name). */
export const LEFTOVER_PATTERN = '--session-id issue-';
/** Thread statuses the night never runs again: running a finished thread would start it over from scratch. */
export const FINISHED_STATUSES = Object.freeze(['succeeded', 'failed', 'refused']);
/** The folder of the nights' checkpoint files, under the project root: one `<nightId>.sqlite` per night. */
export const STATE_DIR = path.join('runs', 'state');
/** The machine-wide night lock, under the project root: at most one night runs at a time, whatever its id. */
export const NIGHT_LOCK = path.join(STATE_DIR, 'night.lock');

/**
 * The checkpoint file of one night: `<root>/runs/state/<nightId>.sqlite`. Pure. With one file per night, a later night
 * starts every issue afresh, and a restart with the same nightId resumes this night's threads.
 * @param {string} root     Absolute project root.
 * @param {string} nightId  As run_tirion's sessionIdFor (1 to 64 of ASCII letters, digits, '.', '_', '-', starting
 *   with a letter or digit).
 * @returns {string}
 * @throws {TypeError} for an invalid nightId ('invalid nightId: <value>').
 * @example stateFileFor('C:\\repo', 'night-2026-12-21') // → 'C:\\repo\\runs\\state\\night-2026-12-21.sqlite'
 */
export function stateFileFor(root, nightId) {
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  return path.join(root, STATE_DIR, `${nightId}.sqlite`);
}
const MAX_HOURS = 24;

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;

/**
 * The default night id: 'night-<YYYY-MM-DD>' of now in UTC. Pure.
 * @param {number} now  Epoch ms.
 * @returns {string}
 * @example defaultNightId(Date.UTC(2026, 11, 20, 1)) // → 'night-2026-12-20'
 */
export function defaultNightId(now) {
  return `night-${new Date(now).toISOString().slice(0, 10)}`;
}

/**
 * Parses `npm run night -- (--issues 929,933 | --dev | --backlog [--after <id>] [--dry-run]) [--hours 2] [--night-id <id>]
 * [--no-gate] [--no-hook]`. Pure.
 * @param {string[]} argv  The arguments after the script name.
 * @returns {{ ok: true, options: { issues: number[]|null, dev: boolean, backlog: boolean, hours: number,
 *   nightId: string|null, gate: boolean, hook: boolean, after: string|null, dryRun: boolean } } | { ok: false, error: string }}
 *   Defaults: hours 2, nightId null (the CLI then uses defaultNightId), gate true (--no-gate: no fork PR and no
 *   SonarQube gate; records say so), hook true (--no-hook: the Reproducer runs without the hook_guard hook). issues: in
 *   the order given, duplicates removed; null with --dev or --backlog. ok false (non-empty error) when: not exactly one
 *   of --issues, --dev and --backlog ('give one of --issues, --dev or --backlog'); --issues has no value or an
 *   item that is not a positive integer in digits; --hours is not a number > 0 and <= 24; --night-id has no value, does
 *   fails log.js's isNightId (it must match /^[A-Za-z0-9][A-Za-z0-9._-]*$/ and follow git's branch-name rules: no '..',
 *   no trailing '.' or '.lock') or is longer than 64 characters (Tirion's session-id limit, see
 *   run_tirion's sessionIdFor); an unknown flag or any positional argument.
 *   after (default null): the finished night this one follows, a night id ('invalid --after: <value>'); dryRun (default
 *   false): print the queue and run nothing. Both only with --backlog ('--after needs --backlog', '--dry-run needs
 *   --backlog'), and after must differ from --night-id ('--after must name another night than --night-id').
 * @example parseNightArgs(['--issues', '929,933', '--hours', '2'])
 *   // → { ok: true, options: { issues: [929, 933], dev: false, backlog: false, hours: 2, nightId: null, gate: true, hook: true, after: null, dryRun: false } }
 * @example parseNightArgs(['--dev', '--night-id', 'trial-1', '--no-gate']) // → { ok: true, options: { issues: null, dev: true, backlog: false, hours: 2, nightId: 'trial-1', gate: false, hook: true, after: null, dryRun: false } }
 * @example parseNightArgs(['--issues', '929', '--dev']) // → { ok: false, error: 'give one of --issues, --dev or --backlog' }
 */
export function parseNightArgs(argv) {
  let issues = null;
  let dev = false;
  let backlog = false;
  let gate = true;
  let hook = true;
  let hours = 2;
  let nightId = null;
  let after = null;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--dev' || arg === '--backlog' || arg === '--no-gate' || arg === '--no-hook') {
      if (arg === '--dev') dev = true;
      else if (arg === '--backlog') backlog = true;
      else if (arg === '--no-gate') gate = false;
      else hook = false;
      continue;
    }
    if (!['--issues', '--hours', '--night-id', '--after'].includes(arg)) {
      return { ok: false, error: arg.startsWith('--') ? `unknown flag ${arg}` : `unexpected argument ${arg}` };
    }
    const value = argv[i + 1];
    if (value === undefined || value === '' || value.startsWith('--')) return { ok: false, error: `${arg} needs a value` };
    i += 1;
    if (arg === '--issues') {
      const items = value.split(',').map((s) => s.trim());
      if (items.some((s) => !/^\d+$/.test(s) || !isPositiveInt(Number(s)))) {
        return { ok: false, error: '--issues must be positive integers separated by commas' };
      }
      issues = [...new Set(items.map(Number))];
    } else if (arg === '--hours') {
      hours = Number(value);
      if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) return { ok: false, error: `--hours must be a number > 0 and <= ${MAX_HOURS}` };
    } else {
      if (!isNightId(value)) return { ok: false, error: `invalid ${arg}: ${value}` };
      if (arg === '--after') after = value;
      else nightId = value;
    }
  }
  if ([issues !== null, dev, backlog].filter(Boolean).length !== 1) return { ok: false, error: 'give one of --issues, --dev or --backlog' };
  if (after !== null && !backlog) return { ok: false, error: '--after needs --backlog' };
  if (dryRun && !backlog) return { ok: false, error: '--dry-run needs --backlog' };
  if (after !== null && after === nightId) return { ok: false, error: '--after must name another night than --night-id' };
  return { ok: true, options: { issues, dev, backlog, hours, nightId, gate, hook, after, dryRun } };
}

/**
 * Reads ONLY the issue numbers from the text of eval/dev.json (an array of objects with an `issue` field). Every other
 * field (verdicts, notes, expected values) is ignored and never returned, so nothing else reaches a prompt. Pure.
 * @param {string} text
 * @returns {number[]} The issue numbers in file order, duplicates removed.
 * @throws {TypeError} when text is not JSON, not an array, or an entry has no positive-integer `issue`.
 * @example readDevIssues('[{"issue":929,"verdict":"x"},{"issue":933}]') // → [929, 933]
 * @example readDevIssues('{"issue":929}') // throws TypeError('dev.json must be an array')
 */
export function readDevIssues(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`dev.json is not valid JSON: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(data)) throw new TypeError('dev.json must be an array');
  const issues = data.map((entry, index) => {
    const issue = entry?.issue;
    if (!isPositiveInt(issue)) throw new TypeError(`dev.json entry ${index} has no positive-integer issue`);
    return issue;
  });
  return [...new Set(issues)];
}

/**
 * The issue order of `npm run night -- --backlog` (PLAN.md Phase 3 fix 2): the dev issues, then the holdout issues,
 * then the open dayjs issues pickCandidates keeps, oldest first (createdAt ascending; ties by number), with no issue
 * twice. Pure. Only numbers enter: no answer-key field reaches the night.
 * After an earlier night (input.after), its rechecks come between the holdout and the open issues, and the open issues it
 * already settled are left out: dev, holdout, after.recheck in the order given (without dev and holdout issues), then the
 * open issues not in after.settled.
 * @param {object} input
 * @param {number[]} input.devIssues  @param {number[]} input.holdoutIssues  Positive integers.
 * @param {Array<{ number: number, createdAt: string }>} input.openIssues  fetchIssues' issues.
 * @param {object} input.npm  npmVersions' result (for pickCandidates).
 * @param {typeof import('../tools/pick_candidates.js').pickCandidates} input.pickCandidates
 * @param {{ recheck: number[], settled: number[] }|null} [input.after=null]  The earlier night: the issues it could not
 *   reproduce, and every issue it has a record of.
 * @returns {{ issues: number[], dev: number, holdout: number, recheck: number, open: number, dropped: number, settled: number }}
 *   recheck: rechecks added; open: open issues added (not already in dev, holdout or the rechecks); dropped: open issues
 *   pickCandidates dropped; settled: open candidates left out only because the earlier night settled them (0 without
 *   after).
 * @throws {TypeError} when an issue list (after's two included, 'after.recheck', 'after.settled') is not an array of positive integers, openIssues is not an array, or
 *   pickCandidates is not a function.
 * @example backlogIssues({ devIssues: [929], holdoutIssues: [1272], openIssues: [{ number: 2000, createdAt: '2022-01-01T00:00:00Z', ... }, { number: 1500, createdAt: '2021-01-01T00:00:00Z', ... }], npm, pickCandidates })
 *   // → { issues: [929, 1272, 1500, 2000], dev: 1, holdout: 1, recheck: 0, open: 2, dropped: 0, settled: 0 }
 * @example // the same with after: { recheck: [961, 929], settled: [929, 961, 1500] }
 *   // → { issues: [929, 1272, 961, 2000], dev: 1, holdout: 1, recheck: 1, open: 1, dropped: 0, settled: 1 }
 */
export function backlogIssues(input) {
  const { devIssues, holdoutIssues, openIssues, npm, pickCandidates, after = null } = input ?? {};
  const lists = [['devIssues', devIssues], ['holdoutIssues', holdoutIssues]];
  if (after !== null) lists.push(['after.recheck', after?.recheck], ['after.settled', after?.settled]);
  for (const [name, list] of lists) {
    if (!Array.isArray(list) || !list.every(isPositiveInt)) throw new TypeError(`${name} must be an array of positive integers`);
  }
  if (!Array.isArray(openIssues)) throw new TypeError('openIssues must be an array');
  if (typeof pickCandidates !== 'function') throw new TypeError('pickCandidates must be a function');
  const picked = pickCandidates({ issues: openIssues, npm });
  const created = new Map(openIssues.map((issue) => [issue.number, Date.parse(issue.createdAt)]));
  const open = picked.candidates.map((c) => c.number)
    .sort((a, b) => ((created.get(a) || 0) - (created.get(b) || 0)) || a - b);
  const keyed = new Set([...devIssues, ...holdoutIssues]);
  const queue = new Set([...keyed, ...(after?.recheck ?? [])]);
  const settledIssues = new Set(after?.settled ?? []);
  const recheck = queue.size - keyed.size;
  const fresh = open.filter((n) => !queue.has(n));
  const added = fresh.filter((n) => !settledIssues.has(n));
  const dev = new Set(devIssues).size;
  return {
    issues: [...queue, ...added], dev, holdout: keyed.size - dev, recheck, open: added.length,
    dropped: picked.dropped.length, settled: fresh.length - added.length,
  };
}

/**
 * Reads a positive number from an environment variable's text. Pure.
 * @param {unknown} text
 * @returns {number|null} null when text is not a string, is blank, or is not a finite number above 0.
 * @example positiveNumber('2.5')  // → 2.5
 * @example positiveNumber('0')  // → null
 */
export function positiveNumber(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Reads and checks the night's environment. Pure apart from the injected `exists`.
 *
 * Variables: TIRION_EXE (required; absolute path of tirion.exe that exists), REPRODUCER_MODEL and SCEPTIC_MODEL
 * (required, non-empty, and different from each other), TIRION_SESSION_COST_CAP_USD (required, number > 0),
 * NIGHT_BUDGET_USD (required, number > 0: the night stops cleanly once its Tirion cost reaches it), AUDIT_LOG_KEY
 * (required, at least 16 bytes), FORK_DIR (optional absolute path; default DEFAULT_FORK_DIR), TIRION_PROVIDER_PROFILE
 * (optional; default 'claude-plan'), GITHUB_TOKEN (optional: fetchIssue, and the fork PR tools), SONAR_TOKEN
 * (optional: the SonarQube gate; the CLI requires it and GITHUB_TOKEN unless --no-gate), NIGHT_MAX_REQUESTS (optional
 * positive integer: the night also stops cleanly once its Tirion model requests reach it).
 *
 * @param {Record<string, string|undefined>} env
 * @param {object} options
 * @param {string} options.root  Absolute project root.
 * @param {(file: string) => boolean} [options.exists]  Default: always true (the CLI passes fs.existsSync).
 * @returns {{ ok: true, config: { root: string, tirionExe: string, reproducerModel: string, scepticModel: string,
 *   costCapUsd: number, providerProfile: string, forkDir?: string, token?: string, workRoot: string },
 *   nightBudgetUsd: number, maxRequests: number|null, auditKey: string } | { ok: false, errors: string[] }}
 *   config is ready for buildIssueWorkflow (workRoot = DEFAULT_WORK_ROOT; forkDir, token and sonarToken absent when
 *   unset). maxRequests null when NIGHT_MAX_REQUESTS is unset. errors:
 *   one message per problem, naming the variable, in the order above; 'REPRODUCER_MODEL and SCEPTIC_MODEL must
 *   differ' when they are equal. Secrets are never put in a message.
 * @example readNightEnv({ TIRION_EXE: 'C:\\t\\tirion.exe', REPRODUCER_MODEL: 'claude-opus-5-5', SCEPTIC_MODEL: 'claude-sonnet-5-5',
 *   TIRION_SESSION_COST_CAP_USD: '1', NIGHT_BUDGET_USD: '5', AUDIT_LOG_KEY: '0123456789abcdef' }, { root: 'C:\\repo' })
 *   // → { ok: true, config: { root: 'C:\\repo', tirionExe: 'C:\\t\\tirion.exe', ..., providerProfile: 'claude-plan' }, nightBudgetUsd: 5, auditKey: '0123456789abcdef' }
 * @example readNightEnv({ ..., SCEPTIC_MODEL: 'claude-opus-5-5' }, { root }) // → { ok: false, errors: ['REPRODUCER_MODEL and SCEPTIC_MODEL must differ'] }
 */
export function readNightEnv(env, options) {
  const { root, exists = () => true } = options ?? {};
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('root must be an absolute path');
  const e = env ?? {};
  const errors = [];
  const tirionExe = e.TIRION_EXE;
  if (typeof tirionExe !== 'string' || !path.isAbsolute(tirionExe)) errors.push('TIRION_EXE must be the absolute path of tirion.exe');
  else if (!exists(tirionExe)) errors.push('TIRION_EXE does not exist');
  const reproducerModel = e.REPRODUCER_MODEL?.trim();
  const scepticModel = e.SCEPTIC_MODEL?.trim();
  if (!reproducerModel) errors.push('REPRODUCER_MODEL is required');
  if (!scepticModel) errors.push('SCEPTIC_MODEL is required');
  if (reproducerModel && scepticModel && reproducerModel === scepticModel) errors.push('REPRODUCER_MODEL and SCEPTIC_MODEL must differ');
  const costCapUsd = positiveNumber(e.TIRION_SESSION_COST_CAP_USD);
  if (costCapUsd === null) errors.push('TIRION_SESSION_COST_CAP_USD must be a number > 0');
  const nightBudgetUsd = positiveNumber(e.NIGHT_BUDGET_USD);
  if (nightBudgetUsd === null) errors.push('NIGHT_BUDGET_USD must be a number > 0');
  try {
    auditKey(e.AUDIT_LOG_KEY ?? '');
  } catch {
    errors.push('AUDIT_LOG_KEY must be set, at least 16 bytes');
  }
  const forkDir = e.FORK_DIR?.trim() || undefined;
  if (forkDir !== undefined && !path.isAbsolute(forkDir)) errors.push('FORK_DIR must be an absolute path');
  const rawMax = e.NIGHT_MAX_REQUESTS?.trim() || '';
  const maxRequests = rawMax === '' ? null : Number(rawMax);
  if (maxRequests !== null && (!/^\d+$/.test(rawMax) || !isPositiveInt(maxRequests))) errors.push('NIGHT_MAX_REQUESTS must be a positive integer');
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    config: {
      root, tirionExe, reproducerModel, scepticModel, costCapUsd,
      providerProfile: e.TIRION_PROVIDER_PROFILE?.trim() || 'claude-plan', workRoot: DEFAULT_WORK_ROOT,
      ...(forkDir ? { forkDir } : {}), ...(e.GITHUB_TOKEN ? { token: e.GITHUB_TOKEN } : {}),
      ...(e.SONAR_TOKEN ? { sonarToken: e.SONAR_TOKEN } : {}),
    },
    nightBudgetUsd,
    maxRequests,
    auditKey: e.AUDIT_LOG_KEY,
  };
}

/**
 * Sums the cost column of a night log (each line ends '$<cost with 4 decimals>'), so a restarted night keeps counting
 * what it already spent. Pure.
 * @param {string} text  The log file's text ('' when it doesn't exist yet).
 * @returns {number} The sum; lines that don't end in '  $<digits>.<4 digits>' count 0.
 * @example costFromLog('t  #1  reproducer  written  $0.2100\nt  -  night_start  x  $0.0000\n') // → 0.21
 */
export function costFromLog(text) {
  let total = 0;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = / {2}\$(\d+\.\d{4})$/.exec(line);
    if (match) total += Number(match[1]);
  }
  return total;
}

/**
 * DESTRUCTIVE (risk: high, through killLeftovers): kills leftover night Tirion processes by command line
 * (LEFTOVER_PATTERN), then resets the worktree of every issue they belonged to.
 * @param {object} input
 * @param {typeof killLeftovers} input.killLeftovers
 * @param {typeof resetWorktree} input.resetWorktree
 * @param {string} input.workRoot  Parent of the `issue-<n>` worktrees.
 * @param {Function} [input.run]   Process runner passed to both (default: theirs).
 * @returns {Promise<{ found: number, killed: number, failed: number,
 *   cleaned: Array<{ issue: number, outcome: string, reason?: string }> }>}
 *   Issues are read from each found command line's '--session-id issue-<n>-<role>', once each, ascending. cleaned
 *   holds resetWorktree's outcome per issue ('clean' or 'dirty' with its reason; 'error' with the message when it throws).
 * @throws whatever killLeftovers throws (e.g. the process listing failed); the night logs it and goes on.
 * @example await cleanLeftovers({ killLeftovers, resetWorktree, workRoot }) // nothing left → { found: 0, killed: 0, failed: 0, cleaned: [] }
 */
export async function cleanLeftovers(input) {
  const { killLeftovers: kill, resetWorktree: reset, workRoot, run } = input ?? {};
  const runOpt = run ? { run } : {};
  const result = await kill({ pattern: LEFTOVER_PATTERN, ...runOpt });
  const issues = [...new Set(result.found
    .map((p) => /--session-id issue-(\d+)-/.exec(p.commandLine ?? '')?.[1])
    .filter(Boolean).map(Number))].sort((a, b) => a - b);
  const cleaned = [];
  for (const issue of issues) {
    try {
      const done = await reset({ dir: path.join(workRoot, `issue-${issue}`), ...runOpt });
      cleaned.push({ issue, outcome: done.outcome, ...(done.reason ? { reason: done.reason } : {}) });
    } catch (error) {
      cleaned.push({ issue, outcome: 'error', reason: error.message });
    }
  }
  return { found: result.found.length, killed: result.killed.length, failed: result.failed.length, cleaned };
}

const REAL_NIGHT_DEPS = {
  killLeftovers, resetWorktree, openAuditChain, takeLock, appendLog, createOmega, createWorkflowCheckpointer,
  openStore: (file) => SqliteWorkflowRunStore.open(file),
  timeoutSignal: (ms) => AbortSignal.timeout(ms),
  readText: (file) => readFile(file, 'utf8'),
};

async function readTextOr(readText, file) {
  try {
    return await readText(file);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

function checkNightInput(input) {
  const { issues, hours, nightId, config, nightBudgetUsd, auditKey: key } = input ?? {};
  if (!Array.isArray(issues) || issues.length === 0 || !issues.every(isPositiveInt)) {
    throw new TypeError('issues must be a non-empty array of positive integers');
  }
  if (new Set(issues).size !== issues.length) throw new TypeError('issues must not repeat');
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0 || hours > MAX_HOURS) {
    throw new TypeError(`hours must be a number > 0 and <= ${MAX_HOURS}`);
  }
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  if (config === null || typeof config !== 'object' || typeof config.root !== 'string' || !path.isAbsolute(config.root)) {
    throw new TypeError('config.root must be an absolute path');
  }
  if (typeof nightBudgetUsd !== 'number' || !Number.isFinite(nightBudgetUsd) || nightBudgetUsd <= 0) {
    throw new TypeError('nightBudgetUsd must be a positive finite number');
  }
  auditKey(key);
}

const money = (n) => `$${n.toFixed(4)}`;

/** Step 4b of runNight (and of every morning pass): recovers one unchained last log line, or logs that the log and the chain differ. */
export async function squareLogWithChain({ logText, chain, log, readText }) {
  const chainText = typeof chain.file === 'string' ? await readTextOr(readText, chain.file) : '';
  const fingerprints = chainText.trim() === '' ? [] : chainFingerprints(chainText);
  const plan = planLogRecovery({ logText, fingerprints });
  if (plan.action === 'recover') {
    await chain.append({ line: plan.line, issue: plan.issue, step: plan.step });
    await log.write({ issue: null, step: 'log_recovered', result: 'recovered 1 log line written before the crash' });
  } else if (plan.action === 'differ') {
    await log.write({
      issue: null, step: 'log_check', result: `log and chain differ: ${plan.lines} lines, ${plan.entries} entries`,
    });
  }
}

/**
 * Runs one night: each issue's Omega workflow in order, restart-safe, until done, the deadline or the budget.
 *
 * Order of work:
 *   1. Checks input (TypeError when invalid). drainAt = now() + hours h - drainHeadroomMs(config): the last moment a
 *      step may start, so the step in flight (all its attempts) ends before the deadline. drainAt <= now() → returns
 *      exitCode 2, reason 'hours_too_short' (nothing opened, nothing logged).
 *   2. buildIssueWorkflow({ config: { ...config, nightId }, tools: deps.stepTools, now, run: deps.run }), so every
 *      Tirion session id carries the night (`issue-<n>-<role>-<nightId>`).
 *   3. Takes the machine-wide night lock, deps.takeLock({ lock: <root>/runs/state/night.lock, now }) (folder created),
 *      so at most one night runs at a time whatever its nightId (cleanLeftovers kills every night's Tirion and resets
 *      shared worktrees). Then opens the audit chain at auditDir(root, nightId) with auditKey. Either held by a live
 *      night (code 'EAUDITLOCKED') → exitCode 2, reason 'night_already_running' (nothing logged). From the night lock
 *      on, every step runs inside one try/finally: whatever throws, the store is closed (awaited, its error ignored),
 *      then the chain, then the night lock, so both lock files are always released.
 *   4. spent = costFromLog(<runs/<nightId>.log>) (what this night already spent before a restart).
 *   4b. Squares the log with the chain (a kill between appendLog and chain.append leaves one unchained line):
 *      log_chain's planLogRecovery({ logText: the log's text, fingerprints: chainFingerprints(<chain.file's text>) },
 *      [] when chain.file doesn't exist or is empty). 'recover' → chain.append({ line, issue, step }) for that last
 *      line, then logs step 'log_recovered', issue null, result 'recovered 1 log line written before the crash';
 *      'differ' → changes nothing and logs step 'log_check', issue null, result
 *      'log and chain differ: <lines> lines, <entries> entries'; 'none' → nothing. This runs after the store opens and
 *      before 'night_start'.
 *   5. Opens the SQLite run store at stateFileFor(root, nightId), i.e. <root>/runs/state/<nightId>.sqlite (folder
 *      created), so each night has its own threads and a restart with the same nightId resumes them; checkpointer
 *      createWorkflowCheckpointer({ store, durability: 'sync' }), app createOmega({ journal: false }).
 *   6. Logs 'night_start'; cleanLeftovers (logs 'leftovers'; its error is logged as 'leftovers error: <message>').
 *   7. For each issue in order, first checking the clock and the budget: now() >= drainAt → stop 'deadline';
 *      budget's budgetStop({ spentUsd: spent, limitUsd: nightBudgetUsd, requests, maxRequests }).stop → logs step
 *      'budget_stop' (issue null, result its summary, e.g. 'requests 400 reached the limit 400') and stops 'budget'.
 *      requests: the '[requests <n>]' tags of the log (requestsFromLog at start, then requestsIn of every line written). Then app.getWorkflowState('issue-<n>', { checkpointer }):
 *        - status in FINISHED_STATUSES → logs 'issue_skip' and goes on (never runWorkflow: it would start over);
 *        - 'running' or 'waiting' → resume; no saved run → start. Logs 'issue_start' ('start' or
 *          'resume from <nextNodeIds>').
 *      app.runWorkflow(workflow, { issue }, { threadId, checkpointer, onEvent, drain }) where onEvent is
 *      createStepEventHandler (one log line per step attempt; Tirion cost added to spent; a step timeout runs
 *      cleanLeftovers before Omega retries) and drain = AbortSignal.any([deps.timeoutSignal(drainAt - now()), budget])
 *      (budget aborts once budgetStop says stop, by cost or by requests). Never the hard-abort `signal`. A run drained by
 *      the budget also logs 'budget_stop' before 'issue_end'.
 *   2b. Every step gets chainHead: the audit chain's latest { index, hash } written so far (null before the first
 *      line), which open_pr writes into each PR description.
 *      Result: 'succeeded' → done; 'failed' or 'refused' → failed; 'waiting' → paused (a drained run; the next night
 *      resumes it), and the night stops with 'budget' when the budget aborted the drain, else 'deadline'. A throw
 *      from runWorkflow is logged as 'issue_error' and counts as failed. Logs 'issue_end'. After a run that saw a
 *      step timeout, cleanLeftovers runs again.
 *   8. All issues handled → reason 'done'. Logs 'night_stop' with the summary and prints the summary line.
 *   Log failure: once a chain.append fails after its line reached the log (events.js createNightLog latches), every
 *      later write rejects. The night stops at once with reason 'log_failed' and exitCode 1: nothing more is written
 *      to the log or the chain (no 'issue_end', no 'night_stop'); it prints 'night <id> stopped (log_failed): the audit
 *      chain could not record a log line: <error message>'. Any other throw passes through (after the locks are
 *      released).
 * Night lines carry cost $0, so costFromLog counts each Tirion turn once (on its step line).
 *
 * @param {object} input
 * @param {number[]} input.issues  Non-empty, positive integers, no repeats.
 * @param {number} input.hours     > 0 and <= 24.
 * @param {string} input.nightId   As stateFileFor's nightId (at most 64 characters).
 * @param {object} input.config    Step config (see checkStepConfig); config.root is the project root.
 * @param {number} input.nightBudgetUsd  > 0.
 * @param {number|null} [input.maxRequests=null]  Positive integer (NIGHT_MAX_REQUESTS) or null: no request limit.
 * @param {string|Buffer} input.auditKey  AUDIT_LOG_KEY.
 * @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.deps]  Replacements: stepTools (passed to buildIssueWorkflow as tools), run (process runner),
 *   killLeftovers, resetWorktree, openAuditChain, takeLock (audit_chain's), appendLog, createOmega,
 *   createWorkflowCheckpointer, openStore(file) → run store, timeoutSignal(ms) → AbortSignal, readText(file) → string,
 *   sleep(ms) (passed to the gate and merge polls).
 * @returns {Promise<{ exitCode: 0|1|2,
 *   reason: 'done'|'deadline'|'budget'|'log_failed'|'hours_too_short'|'night_already_running',
 *   counts: { done: number, skipped: number, failed: number, paused: number, notStarted: number }, costUsd: number,
 *   results: Array<{ issue: number, action: 'skip'|'start'|'resume', status: string }> }>}
 *   exitCode 0: the night ended cleanly (done, deadline or budget) with no failed issue; 1: at least one issue failed,
 *   or log_failed; 2: hours_too_short or night_already_running. costUsd: the night's Tirion cost (including before a restart).
 *   Summary line printed and logged: 'night <id> stopped (<reason>): <done> done, <skipped> skipped, <failed> failed,
 *   <paused> paused, <notStarted> not started; Tirion $<spent> of $<budget>'.
 * @throws {TypeError} for invalid input (see above; also maxRequests not a positive integer or null) or a bad config (as buildIssueWorkflow); store / chain errors other
 *   than the lock pass through.
 * @example await runNight({ issues: [929, 933], hours: 2, nightId: 'night-2026-12-20', config, nightBudgetUsd: 5, auditKey })
 *   // prints 'night night-2026-12-20 stopped (done): 2 done, 0 skipped, 0 failed, 0 paused, 0 not started; Tirion $0.6100 of $5.0000'
 *   // → { exitCode: 0, reason: 'done', counts: { done: 2, ... }, costUsd: 0.61, results: [{ issue: 929, action: 'start', status: 'succeeded' }, ...] }
 * @example // the same command after a kill mid-issue 933 → results [{ issue: 929, action: 'skip', status: 'succeeded' }, { issue: 933, action: 'resume', status: 'succeeded' }]
 * @example await runNight({ ..., hours: 0.1 }) // → { exitCode: 2, reason: 'hours_too_short', ... }
 */
export async function runNight(input) {
  checkNightInput(input);
  const { issues, hours, nightId, config, nightBudgetUsd, maxRequests = null, now = Date.now, print = console.log } = input;
  if (maxRequests !== null && !isPositiveInt(maxRequests)) throw new TypeError('maxRequests must be a positive integer or null');
  const deps = { ...REAL_NIGHT_DEPS, ...input.deps };
  const root = config.root;
  const counts = { done: 0, skipped: 0, failed: 0, paused: 0, notStarted: 0 };
  const results = [];
  const startedAt = now();
  const headroom = drainHeadroomMs(config);
  const drainAt = startedAt + hours * 3_600_000 - headroom;
  if (drainAt <= startedAt) {
    print(`error: hours_too_short (each step may need up to ${(headroom / 3_600_000).toFixed(2)} h to finish)`);
    return { exitCode: 2, reason: 'hours_too_short', counts: { ...counts, notStarted: issues.length }, costUsd: 0, results };
  }
  let lastAudit = null;
  const workflow = buildIssueWorkflow({
    config: { ...config, nightId }, tools: deps.stepTools, now, run: deps.run, chainHead: () => lastAudit,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
  });
  const workRoot = config.workRoot ?? DEFAULT_WORK_ROOT;
  const { runsDir } = projectDirs(root);

  const alreadyRunning = (error) => {
    print(`error: night_already_running (${error.message})`);
    return { exitCode: 2, reason: 'night_already_running', counts: { ...counts, notStarted: issues.length }, costUsd: 0, results };
  };
  let nightLock;
  try {
    await mkdir(path.join(root, STATE_DIR), { recursive: true });
    nightLock = await deps.takeLock({ lock: path.join(root, NIGHT_LOCK), now });
  } catch (error) {
    if (error?.code !== 'EAUDITLOCKED') throw error;
    return alreadyRunning(error);
  }
  let chain;
  let log;
  let store;
  let spent = 0;
  let requests = 0;
  let reason = 'done';
  const overBudget = () => budgetStop({ spentUsd: spent, limitUsd: nightBudgetUsd, requests, maxRequests });
  const cleanup = async (issue) => {
    try {
      const done = await cleanLeftovers({ killLeftovers: deps.killLeftovers, resetWorktree: deps.resetWorktree, workRoot, run: deps.run });
      const cleaned = done.cleaned.map((c) => `#${c.issue} ${c.outcome}`).join(', ') || 'none';
      await log.write({ issue, step: 'leftovers', result: `found ${done.found}, killed ${done.killed}, failed ${done.failed}; worktrees ${cleaned}` });
    } catch (error) {
      await log.write({ issue, step: 'leftovers', result: `error: ${error.message}` });
    }
  };

  try {
    try {
      chain = await deps.openAuditChain({ dir: auditDir(root, nightId), key: input.auditKey, now });
    } catch (error) {
      if (error?.code !== 'EAUDITLOCKED') throw error;
      return alreadyRunning(error);
    }
    const chained = createNightLog({ runsDir, nightId, chain, now, appendLog: deps.appendLog });
    log = {
      ...chained,
      write: async (entry) => {
        const written = await chained.write(entry);
        if (Number.isInteger(written?.audit?.index) && typeof written.audit.hash === 'string') {
          lastAudit = { index: written.audit.index, hash: written.audit.hash };
        }
        requests += requestsIn(entry?.result);
        return written;
      },
    };
    const logText = await readTextOr(deps.readText, path.join(runsDir, `${nightId}.log`));
    spent = costFromLog(logText);
    requests = requestsFromLog(logText);
    const stateFile = stateFileFor(root, nightId);
    await mkdir(path.dirname(stateFile), { recursive: true });
    store = await deps.openStore(stateFile);
    const checkpointer = deps.createWorkflowCheckpointer({ store, durability: 'sync' });
    const app = deps.createOmega({ journal: false });
    await squareLogWithChain({ logText, chain, log, readText: deps.readText });
    await log.write({
      issue: null, step: 'night_start',
      result: `issues ${issues.join(',')}; hours ${hours}; budget ${money(nightBudgetUsd)}; spent ${money(spent)}; `
        + `drain at ${new Date(drainAt).toISOString()} (headroom ${Math.round(headroom / 60_000)} min)`,
    });
    await cleanup(null);

    for (let index = 0; index < issues.length; index += 1) {
      const issue = issues[index];
      if (now() >= drainAt) {
        reason = 'deadline';
        break;
      }
      if (overBudget().stop) {
        reason = 'budget';
        await log.write({ issue: null, step: 'budget_stop', result: overBudget().summary });
        break;
      }
      const threadId = threadIdFor(issue);
      const state = await app.getWorkflowState(threadId, { checkpointer });
      if (state && FINISHED_STATUSES.includes(state.status)) {
        counts.skipped += 1;
        results.push({ issue, action: 'skip', status: state.status });
        await log.write({ issue, step: 'issue_skip', result: `thread ${state.status}` });
        continue;
      }
      const action = state ? 'resume' : 'start';
      await log.write({ issue, step: 'issue_start', result: state ? `resume from ${state.nextNodeIds.join(',') || '-'}` : 'start' });

      const budget = new AbortController();
      const stepLog = {
        ...log,
        write: async (entry) => {
          const written = await log.write(entry);
          if (overBudget().stop && !budget.signal.aborted) budget.abort(new Error(overBudget().summary));
          return written;
        },
      };
      const onEvent = createStepEventHandler({
        issue, log: stepLog,
        onStepCost: (cost) => {
          spent += cost;
          if (overBudget().stop && !budget.signal.aborted) budget.abort(new Error(overBudget().summary));
        },
        onTimeout: () => cleanup(issue),
      });
      const drain = AbortSignal.any([deps.timeoutSignal(Math.max(0, drainAt - now())), budget.signal]);
      let status;
      let detail;
      try {
        const run = await app.runWorkflow(workflow, { issue }, { threadId, checkpointer, onEvent, drain });
        status = run.status;
        const output = run.output !== null && typeof run.output === 'object' ? run.output : {};
        detail = output.summary ?? output.error ?? (output.waiting?.drained ? output.waiting.reason : '');
      } catch (error) {
        status = 'error';
        await log.write({ issue, step: 'issue_error', result: error.message });
      }
      results.push({ issue, action, status });
      const drainedByBudget = status === 'waiting' && budget.signal.aborted;
      if (drainedByBudget) await log.write({ issue: null, step: 'budget_stop', result: overBudget().summary });
      await log.write({ issue, step: 'issue_end', result: `${status}${detail ? `: ${detail}` : ''}` });
      if (onEvent.stats().timeouts > 0) await cleanup(issue);
      if (status === 'succeeded') counts.done += 1;
      else if (status === 'waiting') counts.paused += 1;
      else counts.failed += 1;
      if (status === 'waiting') {
        reason = drainedByBudget ? 'budget' : 'deadline';
        counts.notStarted = issues.length - index - 1;
        break;
      }
    }
    if (reason !== 'done' && counts.notStarted === 0) {
      counts.notStarted = issues.length - results.length;
    }
    const summary = `night ${nightId} stopped (${reason}): ${counts.done} done, ${counts.skipped} skipped, `
      + `${counts.failed} failed, ${counts.paused} paused, ${counts.notStarted} not started; `
      + `Tirion ${money(spent)} of ${money(nightBudgetUsd)}`;
    await log.write({ issue: null, step: 'night_stop', result: summary });
    print(summary);
  } catch (error) {
    if (!log?.failure()) throw error;
    reason = 'log_failed';
    print(`night ${nightId} stopped (log_failed): the audit chain could not record a log line: ${log.failure().message}`);
    return { exitCode: 1, reason, counts, costUsd: spent, results };
  } finally {
    try {
      await store?.close?.();
    } catch {
      // A failing store close must not keep the locks.
    } finally {
      try {
        await chain?.close();
      } finally {
        await nightLock.release();
      }
    }
  }
  return { exitCode: counts.failed > 0 ? 1 : 0, reason, counts, costUsd: spent, results };
}
