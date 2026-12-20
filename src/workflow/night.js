import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { SqliteWorkflowRunStore, createOmega, createWorkflowCheckpointer } from '@future-agi/omega-core';
import { projectDirs } from '../cli/common.js';
import { auditDir } from '../cli/verify_log.js';
import { auditKey, openAuditChain, takeLock } from '../tools/audit_chain.js';
import { killLeftovers } from '../tools/kill_leftovers.js';
import { chainFingerprints, planLogRecovery } from '../tools/log_chain.js';
import { appendLog, isNightId } from '../tools/log.js';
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
 * Parses `npm run night -- (--issues 929,933 | --dev) [--hours 2] [--night-id <id>]`. Pure.
 * @param {string[]} argv  The arguments after the script name.
 * @returns {{ ok: true, options: { issues: number[]|null, dev: boolean, hours: number, nightId: string|null } }
 *   | { ok: false, error: string }}
 *   Defaults: hours 2, nightId null (the CLI then uses defaultNightId). issues: in the order given, duplicates removed;
 *   null with --dev. ok false (non-empty error) when: neither or both of --issues and --dev; --issues has no value or an
 *   item that is not a positive integer in digits; --hours is not a number > 0 and <= 24; --night-id has no value, does
 *   not match /^[A-Za-z0-9][A-Za-z0-9._-]*$/ or is longer than 64 characters (Tirion's session-id limit, see
 *   run_tirion's sessionIdFor); an unknown flag or any positional argument.
 * @example parseNightArgs(['--issues', '929,933', '--hours', '2'])
 *   // → { ok: true, options: { issues: [929, 933], dev: false, hours: 2, nightId: null } }
 * @example parseNightArgs(['--dev', '--night-id', 'trial-1']) // → { ok: true, options: { issues: null, dev: true, hours: 2, nightId: 'trial-1' } }
 * @example parseNightArgs(['--issues', '929', '--dev']) // → { ok: false, error: 'give --issues or --dev, not both' }
 */
export function parseNightArgs(argv) {
  let issues = null;
  let dev = false;
  let hours = 2;
  let nightId = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dev') {
      dev = true;
      continue;
    }
    if (!['--issues', '--hours', '--night-id'].includes(arg)) {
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
      if (!isNightId(value)) return { ok: false, error: `invalid --night-id: ${value}` };
      nightId = value;
    }
  }
  if (issues === null && !dev) return { ok: false, error: 'give --issues <n,n,...> or --dev' };
  if (issues !== null && dev) return { ok: false, error: 'give --issues or --dev, not both' };
  return { ok: true, options: { issues, dev, hours, nightId } };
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

function positiveNumber(text) {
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
 * (optional; default 'claude-plan'), GITHUB_TOKEN (optional, passed to fetchIssue only).
 *
 * @param {Record<string, string|undefined>} env
 * @param {object} options
 * @param {string} options.root  Absolute project root.
 * @param {(file: string) => boolean} [options.exists]  Default: always true (the CLI passes fs.existsSync).
 * @returns {{ ok: true, config: { root: string, tirionExe: string, reproducerModel: string, scepticModel: string,
 *   costCapUsd: number, providerProfile: string, forkDir?: string, token?: string, workRoot: string },
 *   nightBudgetUsd: number, auditKey: string } | { ok: false, errors: string[] }}
 *   config is ready for buildIssueWorkflow (workRoot = DEFAULT_WORK_ROOT; forkDir/token absent when unset). errors:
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
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    config: {
      root, tirionExe, reproducerModel, scepticModel, costCapUsd,
      providerProfile: e.TIRION_PROVIDER_PROFILE?.trim() || 'claude-plan', workRoot: DEFAULT_WORK_ROOT,
      ...(forkDir ? { forkDir } : {}), ...(e.GITHUB_TOKEN ? { token: e.GITHUB_TOKEN } : {}),
    },
    nightBudgetUsd,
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

/** Step 4b of runNight: recovers one unchained last log line, or logs that the log and the chain differ. */
async function squareLogWithChain({ logText, chain, log, readText }) {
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
 *      spent >= nightBudgetUsd → stop 'budget'. Then app.getWorkflowState('issue-<n>', { checkpointer }):
 *        - status in FINISHED_STATUSES → logs 'issue_skip' and goes on (never runWorkflow: it would start over);
 *        - 'running' or 'waiting' → resume; no saved run → start. Logs 'issue_start' ('start' or
 *          'resume from <nextNodeIds>').
 *      app.runWorkflow(workflow, { issue }, { threadId, checkpointer, onEvent, drain }) where onEvent is
 *      createStepEventHandler (one log line per step attempt; Tirion cost added to spent; a step timeout runs
 *      cleanLeftovers before Omega retries) and drain = AbortSignal.any([deps.timeoutSignal(drainAt - now()), budget])
 *      (budget aborts once spent >= nightBudgetUsd). Never the hard-abort `signal`.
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
 * @param {string|Buffer} input.auditKey  AUDIT_LOG_KEY.
 * @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.deps]  Replacements: stepTools (passed to buildIssueWorkflow as tools), run (process runner),
 *   killLeftovers, resetWorktree, openAuditChain, takeLock (audit_chain's), appendLog, createOmega,
 *   createWorkflowCheckpointer, openStore(file) → run store, timeoutSignal(ms) → AbortSignal, readText(file) → string.
 * @returns {Promise<{ exitCode: 0|1|2,
 *   reason: 'done'|'deadline'|'budget'|'log_failed'|'hours_too_short'|'night_already_running',
 *   counts: { done: number, skipped: number, failed: number, paused: number, notStarted: number }, costUsd: number,
 *   results: Array<{ issue: number, action: 'skip'|'start'|'resume', status: string }> }>}
 *   exitCode 0: the night ended cleanly (done, deadline or budget) with no failed issue; 1: at least one issue failed,
 *   or log_failed; 2: hours_too_short or night_already_running. costUsd: the night's Tirion cost (including before a restart).
 *   Summary line printed and logged: 'night <id> stopped (<reason>): <done> done, <skipped> skipped, <failed> failed,
 *   <paused> paused, <notStarted> not started; Tirion $<spent> of $<budget>'.
 * @throws {TypeError} for invalid input (see above) or a bad config (as buildIssueWorkflow); store / chain errors other
 *   than the lock pass through.
 * @example await runNight({ issues: [929, 933], hours: 2, nightId: 'night-2026-12-20', config, nightBudgetUsd: 5, auditKey })
 *   // prints 'night night-2026-12-20 stopped (done): 2 done, 0 skipped, 0 failed, 0 paused, 0 not started; Tirion $0.6100 of $5.0000'
 *   // → { exitCode: 0, reason: 'done', counts: { done: 2, ... }, costUsd: 0.61, results: [{ issue: 929, action: 'start', status: 'succeeded' }, ...] }
 * @example // the same command after a kill mid-issue 933 → results [{ issue: 929, action: 'skip', status: 'succeeded' }, { issue: 933, action: 'resume', status: 'succeeded' }]
 * @example await runNight({ ..., hours: 0.1 }) // → { exitCode: 2, reason: 'hours_too_short', ... }
 */
export async function runNight(input) {
  checkNightInput(input);
  const { issues, hours, nightId, config, nightBudgetUsd, now = Date.now, print = console.log } = input;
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
  const workflow = buildIssueWorkflow({ config: { ...config, nightId }, tools: deps.stepTools, now, run: deps.run });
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
  let reason = 'done';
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
    log = createNightLog({ runsDir, nightId, chain, now, appendLog: deps.appendLog });
    const logText = await readTextOr(deps.readText, path.join(runsDir, `${nightId}.log`));
    spent = costFromLog(logText);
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
      if (spent >= nightBudgetUsd) {
        reason = 'budget';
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
      const onEvent = createStepEventHandler({
        issue, log,
        onStepCost: (cost) => {
          spent += cost;
          if (spent >= nightBudgetUsd && !budget.signal.aborted) budget.abort(new Error('night budget reached'));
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
      await log.write({ issue, step: 'issue_end', result: `${status}${detail ? `: ${detail}` : ''}` });
      if (onEvent.stats().timeouts > 0) await cleanup(issue);
      if (status === 'succeeded') counts.done += 1;
      else if (status === 'waiting') counts.paused += 1;
      else counts.failed += 1;
      if (status === 'waiting') {
        reason = budget.signal.aborted ? 'budget' : 'deadline';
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
