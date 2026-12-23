import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildReproducerPrompt, parseReproducerResult } from '../agents/reproducer.js';
import { SCEPTIC_SCHEMA, buildScepticPrompt, parseScepticResult } from '../agents/sceptic.js';
import { projectDirs } from '../cli/common.js';
import { checkFormatPlugin, checkProofSource, checkTest } from '../tools/check_test.js';
import { fetchIssue } from '../tools/fetch_issues.js';
import { PROBE_OUTCOMES, findFixVersion } from '../tools/find_fix_version.js';
import { installVersion, npmVersions } from '../tools/install_version.js';
import { nightLedgerDir, writeRecord } from '../tools/ledger.js';
import { lessonsFileFor, recallLesson } from '../tools/lessons.js';
import { pickCandidates } from '../tools/pick_candidates.js';
import { runRepro } from '../tools/run_repro.js';
import { isNightId } from '../tools/log.js';
import { requestsTag } from '../tools/budget.js';
import { lintForkTest } from '../tools/fork_lint.js';
import { toForkTest } from '../tools/fork_test.js';
import { FORK_REPO } from '../tools/github_api.js';
import { hooksConfigFor, refusalsFileFor } from '../tools/hook_guard.js';
import { runZones } from '../tools/issue_zones.js';
import { renameWithRetry } from '../tools/rename_retry.js';
import { closePr, closeStalePr, mergeRegressionPr } from '../tools/merge_pr.js';
import { buildPrBody, openPr } from '../tools/open_pr.js';
import { FORK_PROJECT_KEY } from '../tools/sonar_api.js';
import { sonarCoverage } from '../tools/sonar_coverage.js';
import { sonarGate } from '../tools/sonar_gate.js';
import { runTirion } from '../tools/run_tirion.js';
import { decideVerdict } from '../tools/verdict.js';
import { compareVersions } from '../tools/versions.js';
import { DEFAULT_WORK_ROOT, PROJECT_ROOT, prepareWorktree, resetWorktree } from '../tools/worktree.js';

/** Attempts per issue: the first Reproducer try and one retry (the judge → reproducer loop's maxPasses). */
export const MAX_ATTEMPTS = 2;

/** Tirion calls one Sceptic review may take: the first and one retry when it gives no valid answer. */
export const SCEPTIC_TRIES = 2;

/**
 * The default fork clone, the dayjs fork the Reproducer works in: a folder named `dayjs-nightshift` next to this repo,
 * i.e. path.resolve(PROJECT_ROOT, '..', 'dayjs-nightshift') (worktree.js's PROJECT_ROOT), absolute on every platform.
 * FORK_DIR overrides it (see .env.example). No machine- or user-specific path is built in.
 * @example DEFAULT_FORK_DIR // with the repo at /home/ci/still-broken → '/home/ci/dayjs-nightshift'
 */
export const DEFAULT_FORK_DIR = path.resolve(PROJECT_ROOT, '..', 'dayjs-nightshift');

/** The step ids, in flow order. Each is one toolStep of the issue workflow and one role. */
export const STEP_IDS = Object.freeze([
  'scout', 'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk',
]);

/** Shown in already_fixed records: the night finds the fixing version; the bisect pass, run after it, replaces this note. */
export const VERSION_LEVEL_NOTE = 'version level: npm run bisect has not looked for the fixing commit yet';

/** The real modules every step uses; deps.tools replaces any of them (tests pass fakes). */
export const REAL_STEP_TOOLS = Object.freeze({
  fetchIssue, npmVersions, pickCandidates, prepareWorktree, resetWorktree, buildReproducerPrompt, runTirion,
  parseReproducerResult, checkProofSource, checkFormatPlugin, checkTest, installVersion, runRepro, findFixVersion,
  buildScepticPrompt, parseScepticResult, decideVerdict, writeRecord, toForkTest, lintForkTest, openPr,
  sonarGate, mergeRegressionPr, closePr, closeStalePr, sonarCoverage, recallLesson,
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isAbsolute = (v) => typeof v === 'string' && path.isAbsolute(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Checks the step configuration and fills its defaults. Pure. Throws only for misconfiguration.
 *
 * @param {object} config
 * @param {string} config.root          Absolute project root: ledger `<root>/runs/ledger/<nightId>`, cache `<root>/.cache`,
 *   proofsDir `<root>/proofs` (the committed proofs of `npm run record`; the night never writes there: the Clerk writes
 *   to nightProofPath, under runs/).
 * @param {string} [config.forkDir=DEFAULT_FORK_DIR]  Absolute path of the dayjs fork clone.
 * @param {string} [config.workRoot=DEFAULT_WORK_ROOT]  Absolute parent of the per-issue worktrees (`.cache/work`).
 * @param {string} config.tirionExe     Absolute path of tirion.exe.
 * @param {string} config.nightId       The night: part of every Tirion session id (`issue-<n>-<role>-<nightId>`), so
 *   another night never resumes this night's conversations. As run_tirion's sessionIdFor: 1 to 64 ASCII letters,
 *   digits, '.', '_' and '-', starting with a letter or digit.
 * @param {string} config.reproducerModel  Base model of the Reproducer.
 * @param {string} config.scepticModel     Base model of the Sceptic; must differ from reproducerModel.
 * @param {string} [config.providerProfile='claude-plan']
 * @param {number} config.costCapUsd    Positive finite number: Tirion's per-session cost cap.
 * @param {number} [config.reproducerTimeoutSec=900]  Positive integer.
 * @param {number} [config.scepticTimeoutSec=300]     Positive integer.
 * @param {number} [config.reproducerMaxRequests=40]  Positive integer.
 * @param {number} [config.scepticMaxRequests=8]      Positive integer.
 * @param {string} [config.tz='UTC']    IANA zone the proofs run in.
 * @param {string} [config.token]       GitHub token (fork only): fetchIssue, and with gate the PR tools.
 * @param {typeof fetch} [config.fetch=globalThis.fetch]
 * @param {boolean} [config.gate=false]  Send every proof through a fork PR and the SonarQube gate (open_pr,
 *   sonar_gate, publish). The night CLI turns it on unless --no-gate; false skips those steps, and records say so.
 * @param {string} [config.sonarToken]   SONAR_TOKEN; required (non-empty) with gate, as is token.
 * @param {string} [config.forkRepo=FORK_REPO]  @param {string} [config.sonarProjectKey=FORK_PROJECT_KEY]
 * @param {number} [config.gateTimeoutMs=480000]  @param {number} [config.gateIntervalMs=30000]
 * @param {number} [config.mergeTimeoutMs=600000]  Positive integers: sonarGate's and mergeRegressionPr's waits
 *   (stepTimeouts adds headroom on top).
 * @param {boolean} [config.guardHook=false]  Pass hook_guard's PreToolUse hook to the Reproducer (--hooks-config), so a
 *   forbidden edit is refused before it happens and logged to refusalsFileFor(root, nightId).
 * @param {string} [config.nodeExe=process.execPath]  Absolute: the node that runs the hook.
 * @returns {object} A new object with every field above set (token stays undefined when not given), plus
 *   ledgerRoot (`<root>/runs/ledger`, every night's folder), ledgerDir (this night's own folder in it,
 *   `<root>/runs/ledger/<nightId>`: a night never overwrites another night's records), cacheDir and proofsDir (absolute).
 * @throws {TypeError} when config is not an object; root, forkDir, workRoot or tirionExe is not an absolute path;
 *   nightId is missing or invalid ('invalid nightId: <value>'); a model or providerProfile is not a non-empty string; the two models are equal ('reproducerModel and
 *   scepticModel must differ'); costCapUsd is not a positive finite number; a timeout or max-requests value is not a
 *   positive integer; tz is not a non-empty string; fetch is not a function; gate or guardHook is not a boolean; gate
 *   is true without a non-empty token and sonarToken ('gate needs GITHUB_TOKEN and SONAR_TOKEN'); a gate or merge
 *   wait is not a positive integer; nodeExe is not absolute.
 * @example checkStepConfig({ root: 'C:\\repo', tirionExe: 'C:\\t\\tirion.exe', nightId: 'night-2026-12-21', reproducerModel: 'claude-opus-5-5', scepticModel: 'claude-sonnet-5-5', costCapUsd: 1 })
 *   // → { root: 'C:\\repo', forkDir: DEFAULT_FORK_DIR, workRoot: DEFAULT_WORK_ROOT, providerProfile: 'claude-plan',
 *   //     reproducerTimeoutSec: 900, scepticTimeoutSec: 300, ..., ledgerRoot: 'C:\\repo\\runs\\ledger',
 *   //     ledgerDir: 'C:\\repo\\runs\\ledger\\night-2026-12-21', ... }
 * @example checkStepConfig({ ..., reproducerModel: 'm', scepticModel: 'm' })  // throws TypeError('reproducerModel and scepticModel must differ')
 */
export function checkStepConfig(config) {
  if (!isPlainObject(config)) throw new TypeError('config must be an object');
  const out = {
    forkDir: DEFAULT_FORK_DIR, workRoot: DEFAULT_WORK_ROOT, providerProfile: 'claude-plan',
    reproducerTimeoutSec: 900, scepticTimeoutSec: 300, reproducerMaxRequests: 40, scepticMaxRequests: 8,
    tz: 'UTC', fetch: globalThis.fetch, gate: false, forkRepo: FORK_REPO, sonarProjectKey: FORK_PROJECT_KEY,
    gateTimeoutMs: 480_000, gateIntervalMs: 30_000, mergeTimeoutMs: 600_000, guardHook: false, nodeExe: process.execPath,
    ...Object.fromEntries(Object.entries(config).filter(([, v]) => v !== undefined)),
  };
  for (const key of ['root', 'forkDir', 'workRoot', 'tirionExe']) {
    if (!isAbsolute(out[key])) throw new TypeError(`${key} must be an absolute path`);
  }
  if (!isNightId(out.nightId)) throw new TypeError(`invalid nightId: ${out.nightId}`);
  for (const key of ['reproducerModel', 'scepticModel', 'providerProfile', 'tz']) {
    if (!isText(out[key])) throw new TypeError(`${key} must be a non-empty string`);
  }
  if (out.reproducerModel === out.scepticModel) throw new TypeError('reproducerModel and scepticModel must differ');
  if (typeof out.costCapUsd !== 'number' || !Number.isFinite(out.costCapUsd) || out.costCapUsd <= 0) {
    throw new TypeError('costCapUsd must be a positive finite number');
  }
  for (const key of ['reproducerTimeoutSec', 'scepticTimeoutSec', 'reproducerMaxRequests', 'scepticMaxRequests']) {
    if (!isPositiveInt(out[key])) throw new TypeError(`${key} must be a positive integer`);
  }
  if (typeof out.fetch !== 'function') throw new TypeError('fetch must be a function');
  if (typeof out.gate !== 'boolean' || typeof out.guardHook !== 'boolean') throw new TypeError('gate and guardHook must be booleans');
  if (out.gate && (!isText(out.token) || !isText(out.sonarToken))) throw new TypeError('gate needs GITHUB_TOKEN and SONAR_TOKEN');
  for (const key of ['gateTimeoutMs', 'gateIntervalMs', 'mergeTimeoutMs']) {
    if (!isPositiveInt(out[key])) throw new TypeError(`${key} must be a positive integer`);
  }
  if (!isAbsolute(out.nodeExe)) throw new TypeError('nodeExe must be an absolute path');
  const { ledgerDir: ledgerRoot, cacheDir, proofsDir } = projectDirs(out.root);
  return { ...out, ledgerRoot, ledgerDir: nightLedgerDir(ledgerRoot, out.nightId), cacheDir, proofsDir };
}

/**
 * Builds the dependencies every step reads, from a config and optional replacements. Throws as checkStepConfig.
 * @param {object} deps
 * @param {object} deps.config  See checkStepConfig.
 * @param {Partial<typeof REAL_STEP_TOOLS>} [deps.tools]  Replacements for the real modules (missing ones stay real).
 * @param {() => number} [deps.now=Date.now]
 * @param {(file: string, args: string[], options: object) => Promise<object>} [deps.run]  Process runner passed to
 *   prepareWorktree, resetWorktree and openPr (their `run`); default: theirs.
 * @param {() => ({ index: number, hash: string }|null)} [deps.chainHead]  The audit chain's latest entry, written into
 *   every PR description; default () => null.
 * @param {(ms: number) => Promise<void>} [deps.sleep]  Passed to sonarGate and mergeRegressionPr; default: theirs.
 * @returns {{ config: object, tools: object, now: () => number, run: Function|undefined, chainHead: Function,
 *   sleep: Function|undefined }}
 * @throws {TypeError} as checkStepConfig; when tools is not an object or a tool is not a function; now, chainHead or
 *   sleep is given and is not a function.
 * @example const deps = createStepDeps({ config, tools: { runTirion: fakeRunTirion } })
 */
export function createStepDeps(deps) {
  const { config, tools = {}, now = Date.now, run, chainHead = () => null, sleep } = deps ?? {};
  if (!isPlainObject(tools)) throw new TypeError('tools must be an object');
  const merged = { ...REAL_STEP_TOOLS, ...tools };
  for (const [name, fn] of Object.entries(merged)) {
    if (typeof fn !== 'function') throw new TypeError(`tools.${name} must be a function`);
  }
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  if (run !== undefined && typeof run !== 'function') throw new TypeError('run must be a function');
  if (typeof chainHead !== 'function') throw new TypeError('chainHead must be a function');
  if (sleep !== undefined && typeof sleep !== 'function') throw new TypeError('sleep must be a function');
  return { config: checkStepConfig(config), tools: merged, now, run, chainHead, sleep };
}

/**
 * A small, plain JSON view of a runRepro result (what checkpoints and the ledger keep). zone: the zone the run was
 * asked for (tz is the zone the child resolved, with tzOffsetMinutes as proof); left out when not given.
 */
function runSummary(run, version, attempt, zone) {
  return {
    kind: 'repro', attempt, version, outcome: run.outcome, reason: run.reason, tz: run.tz,
    tzOffsetMinutes: run.tzOffsetMinutes, tests: run.tests, failures: run.failures, ...(zone === undefined ? {} : { zone }),
  };
}

/** The zones a proof runs in: the Scout's zones, or [its tz] for a Scout output from before zones existed. */
function zonesOf(scout) {
  return Array.isArray(scout?.zones) && scout.zones.length > 0 ? scout.zones : [scout.tz];
}

/** Where the base zone sits in a zone list: runZones puts it last; the last index when it is missing. */
function baseIndexOf(zones, base) {
  const at = zones.lastIndexOf(base);
  return at === -1 ? zones.length - 1 : at;
}

function checkIssueArg(issue) {
  if (!isPositiveInt(issue)) throw new TypeError(`issue must be a positive integer, got ${issue}`);
}

function checkAttemptOf(content, name) {
  if (!isPlainObject(content) || !isPositiveInt(content.attempt) || content.attempt > MAX_ATTEMPTS) {
    throw new TypeError(`${name} must be a step output with attempt 1..${MAX_ATTEMPTS}`);
  }
  return content.attempt;
}

/** The step output when it belongs to this attempt, else null (a loop pass keeps the last pass's outputs). */
function sameAttempt(content, attempt) {
  return isPlainObject(content) && content.attempt === attempt ? content : null;
}

async function writeJsonAtomically(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await renameWithRetry(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

async function readJsonOr(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return fallback;
    throw error;
  }
}

/**
 * A fresh plain-JSON copy. Values that reach a step through Omega's templates are not plain objects (the ledger's
 * isDeepStrictEqual check rejects them as 'record is not plain JSON'), so records are copied before writeRecord.
 */
function toPlainJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Text as one log line shows it: whitespace collapsed to single spaces, trimmed, cut to `max` characters plus '…'. Pure.
 * @param {unknown} text  null and undefined count as ''.
 * @param {number} [max=300]
 * @returns {string}
 * @example clip('a\n b')  // → 'a b'
 */
export function clip(text, max = 300) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

const costOf = (result) => (typeof result?.costUsd === 'number' && Number.isFinite(result.costUsd) && result.costUsd >= 0 ? result.costUsd : 0);

/** The most characters of an earlier night's test the Reproducer is shown. */
const MAX_EARLIER_TEST = 4000;

/**
 * What an earlier night learned about an issue it could not reproduce, with that night's last test: { lesson, note }.
 * A memory that can't be read never stops an issue: it gives no lesson and a note for the log.
 */
async function lessonFor(issue, { config, tools, now }) {
  let found;
  try {
    found = await tools.recallLesson({ file: lessonsFileFor(config.root), issue, notFrom: config.nightId, now });
  } catch {
    return { lesson: null, note: ', lesson unreadable' };
  }
  if (!isPlainObject(found)) return { lesson: null, note: '' };
  let earlierTest = null;
  if (typeof found.proofFile === 'string' && found.proofFile.startsWith('runs/proofs/') && !found.proofFile.split('/').includes('..')) {
    try {
      earlierTest = (await readFile(path.join(config.root, found.proofFile), 'utf8')).slice(0, MAX_EARLIER_TEST);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return {
    lesson: { nightId: found.nightId, reason: found.reason, attempts: found.attempts, earlierTest },
    note: `, recheck of ${found.nightId}`,
  };
}

/**
 * Scout (code): reads the issue (cached), the published dayjs versions, and the version the issue reports.
 * A dropped or unreadable issue is a value (outcome 'not_checked'), which the workflow sends straight to the Clerk.
 *
 * @param {{ issue: number }} args  issue: positive integer (the workflow input's issue).
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ outcome: 'ready'|'not_checked', issue: { number: number, title: string, body: string }|null,
 *   reportedVersion: string|null, versionSource: 'issue_text'|'release_at_creation'|null, latestVersion: string|null,
 *   tz: string, zones: string[], lesson: { nightId: string, reason: string, attempts: string[], earlierTest: string|null }|null,
 *   reason: string|null, summary: string }>}  Plain JSON. tz = deps.config.tz (default
 *   'UTC'). zones = runZones({ base: tz, text: title + '\n' + body }): up to 3 zones the issue writes by name or as a UTC offset,
 *   then tz last (PLAN.md Phase 3 fix 1); [tz] when the issue is unavailable.
 *   1. tools.fetchIssue({ number, token, fetch, cacheDir, now }) gives no issue (outcome 'not_found', or
 *      'rate_limited' with no cache) → 'not_checked', reason 'issue_unavailable:<its outcome>', issue null, versions null.
 *   2. tools.npmVersions({ fetch, cacheDir, now }); latestVersion = its latest.
 *   3. tools.pickCandidates({ issues: [issue], npm }) drops it → 'not_checked', reason 'dropped:<its reason>' (or
 *      'dropped:not_picked' when neither list holds it), reportedVersion null.
 *   4. Otherwise 'ready' with the candidate's reportedVersion and versionSource, reason null.
 *   5. A ready issue's lesson: tools.recallLesson({ file: lessonsFileFor(root), issue, notFrom: nightId, now }), i.e. why an
 *      earlier night could not reproduce it. null when there is none (and always for 'not_checked'). earlierTest: the first
 *      4000 characters of <root>/<the lesson's proofFile> when it is under runs/proofs/ and exists, else null. A
 *      recallLesson that rejects gives lesson null: a broken memory never stops an issue.
 *   summary: 'ready <reported> (<source>), latest <latest>' (plus ', zones <a>,<b>' when there is more than one zone, then
 *   ', recheck of <nightId>' with a lesson, or ', lesson unreadable' when recallLesson rejected) or 'not_checked <reason>'.
 * @throws {TypeError} when issue is not a positive integer. fetchIssue / npmVersions rejections (network down and no
 *   cache) pass through, so the step's retry runs it again.
 * @example await scoutStep({ issue: 929 }, deps)
 *   // → { outcome: 'ready', issue: { number: 929, title: '...', body: '...' }, reportedVersion: '1.8.28',
 *   //     versionSource: 'issue_text', latestVersion: '1.11.13', tz: 'UTC', reason: null, summary: 'ready 1.8.28 (issue_text), latest 1.11.13' }
 * @example // a feature request → { outcome: 'not_checked', reason: 'dropped:feature_request', reportedVersion: null, latestVersion: '1.11.13', ... }
 */
export async function scoutStep(args, deps) {
  const { issue } = args ?? {};
  checkIssueArg(issue);
  const { config, tools, now } = deps;
  const tz = config.tz;
  const notChecked = (reason, found, latestVersion, zones = [tz]) => ({
    outcome: 'not_checked', issue: found, reportedVersion: null, versionSource: null, latestVersion, tz, zones, lesson: null, reason,
    summary: `not_checked ${reason}`,
  });
  const fetched = await tools.fetchIssue({ number: issue, token: config.token, fetch: config.fetch, cacheDir: config.cacheDir, now });
  if (!isPlainObject(fetched?.issue)) return notChecked(`issue_unavailable:${fetched?.outcome ?? 'unknown'}`, null, null);
  const found = { number: issue, title: String(fetched.issue.title ?? ''), body: String(fetched.issue.body ?? '') };
  const zones = runZones({ base: tz, text: `${found.title}\n${found.body}` });
  const npm = await tools.npmVersions({ fetch: config.fetch, cacheDir: config.cacheDir, now });
  const latestVersion = npm.latest;
  const picked = tools.pickCandidates({ issues: [fetched.issue], npm });
  const candidate = picked.candidates.find((c) => c.number === issue);
  if (!candidate) {
    const drop = picked.dropped.find((d) => d.number === issue);
    return notChecked(`dropped:${drop?.reason ?? 'not_picked'}`, found, latestVersion, zones);
  }
  const { lesson, note } = await lessonFor(issue, deps);
  return {
    outcome: 'ready', issue: found, reportedVersion: candidate.reportedVersion, versionSource: candidate.versionSource,
    latestVersion, tz, zones, lesson, reason: null,
    summary: `ready ${candidate.reportedVersion} (${candidate.versionSource}), latest ${latestVersion}`
      + `${zones.length > 1 ? `, zones ${zones.join(',')}` : ''}${note}`,
  };
}

/**
 * Where the Reproducer's proof for one issue, night and attempt is saved: `<cacheDir>/proofs/issue-<n>-<nightId>-
 * attempt-<a>.test.cjs`. Pure. The night is in the name so a later night never reuses an earlier night's proof (a new
 * night starts fresh).
 * @param {string} cacheDir  @param {number} issue  Positive integer.  @param {string} nightId  As log.js's isNightId.
 * @param {number} attempt  1..MAX_ATTEMPTS.
 * @returns {string}
 * @throws {TypeError} for a bad issue, nightId ('invalid nightId: <value>') or attempt.
 * @example savedProofPath('C:\\r\\.cache', 929, 'night-2026-12-21', 1)  // → 'C:\\r\\.cache\\proofs\\issue-929-night-2026-12-21-attempt-1.test.cjs'
 */
export function savedProofPath(cacheDir, issue, nightId, attempt) {
  checkIssueArg(issue);
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  if (!isPositiveInt(attempt) || attempt > MAX_ATTEMPTS) throw new TypeError(`attempt must be 1..${MAX_ATTEMPTS}`);
  return path.join(cacheDir, 'proofs', `issue-${issue}-${nightId}-attempt-${attempt}.test.cjs`);
}

async function isNonEmptyFile(file) {
  try {
    const info = await stat(file);
    return info.isFile() && info.size > 0;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Reproducer (Tirion): prepares the issue's worktree and asks Tirion to write `proof.test.cjs` there. A Tirion
 * timeout or failure is a value (outcome 'no_proof'); the workflow sends it to the judge as unsettled.
 *
 * Attempt = judge.attempt + 1 when the judge sent the issue back (judge.retry true), else 1. Steps:
 *   0. A proof already saved for this issue, night and attempt (savedProofPath(cacheDir, issue, nightId, attempt), a
 *      non-empty file) is reused: outcome 'written', tirionOutcome 'reused', costUsd 0, modelRequests null, summary
 *      'written attempt <a> (saved proof reused)'; no worktree or Tirion call. Why: after a log_failed stop Omega starts
 *      the thread over (trial-2026-12-20c), and the resumed Tirion session believes it already wrote the file, so a
 *      rerun would answer without writing it (proof_missing) and waste the attempt.
 *   1. tools.prepareWorktree({ forkDir, workRoot, issue, run? }); 'failed' → 'no_proof', reason
 *      'worktree_failed:<its step>' (Tirion is not called).
 *   2. When it was 'reused' (attempt 2, or a rerun after a crash), tools.resetWorktree({ dir, run? }) first; not
 *      'clean' → 'no_proof', reason 'worktree_dirty:<its reason>'.
 *   3. tools.buildReproducerPrompt({ issue: scout.issue, reportedVersion, latestVersion, retryReason, tz, zones,
 *      notFoundValues, sonarFindings, lintFindings, crashErrors, lesson: scout.lesson ?? null }), where retryReason = judge.reason on attempt 2, else null; zones =
 *      scout.zones (or [tz] when missing); notFoundValues = judge.notFound, sonarFindings = judge.sonarFindings,
 *      lintFindings = judge.lintFindings and crashErrors = judge.crashErrors on attempt 2 when each is an array, else [].
 *   4. tools.runTirion({ role: 'reproducer', issue, nightId, cwd: dir, prompt, model: reproducerModel, providerProfile,
 *      timeoutSec: reproducerTimeoutSec, maxRequests: reproducerMaxRequests, costCapUsd, tirionExe, signal }), plus,
 *      with config.guardHook, hooksConfig = hooksConfigFor({ role: 'reproducer', issue, worktree: dir, logFile:
 *      refusalsFileFor(root, nightId), allowed: ['proof.test.cjs'], nodeExe }).
 *   5. tools.parseReproducerResult({ result, cwd: dir }). 'written' → the proof is copied to
 *      savedProofPath(cacheDir, issue, nightId, attempt) (through a temp file and a rename, so a crash never leaves a
 *      partial copy that step 0 would reuse; so a worktree reset can't lose it) and outcome 'written'; anything else →
 *      'no_proof' with its reason.
 * @param {{ issue: number, scout: object, judge: object|null }} args  scout: scoutStep's output with outcome 'ready';
 *   judge: the previous pass's judgeStep output, or null on the first pass.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @param {{ signal?: AbortSignal }} [ctx]  Omega's tool context; its signal (step timeout) is passed to runTirion.
 * @returns {Promise<{ outcome: 'written'|'no_proof', attempt: number, retryReason: string|null, proofFile: string|null,
 *   proofSha256: string|null, tirionOutcome: string|null, reason: string|null, costUsd: number,
 *   modelRequests: number|null, summary: string }>}
 *   costUsd: the Tirion turn's cost (0 when Tirion was not called or reported none). proofFile: the absolute cached
 *   copy, null unless 'written'. tirionOutcome: parseReproducerResult's outcome; 'reused' for a saved proof; null when
 *   Tirion was not called otherwise.
 *   summary: 'written attempt <a>' or 'no_proof attempt <a>: <reason>', then requestsTag(modelRequests) (' [requests
 *   <n>]' when Tirion reported them), which the night's request budget reads back from the log.
 * @throws {TypeError} issue not a positive integer; scout not 'ready'; judge given but not asking for a retry, or the
 *   attempt would pass MAX_ATTEMPTS (a wiring bug). runTirion / prepareWorktree misconfiguration errors pass through.
 * @example await reproducerStep({ issue: 929, scout, judge: null }, deps, { signal })
 *   // → { outcome: 'written', attempt: 1, retryReason: null, proofFile: '<root>\\.cache\\proofs\\issue-929-night-2026-12-21-attempt-1.test.cjs', costUsd: 0.21, ... }
 * @example // the same step rerun in the same night (a restarted thread) → { outcome: 'written', attempt: 1,
 *   //   tirionOutcome: 'reused', costUsd: 0, summary: 'written attempt 1 (saved proof reused)', ... }; Tirion not called
 * @example await reproducerStep({ issue: 929, scout, judge: { attempt: 1, retry: true, reason: 'weak_test:expected_not_in_issue' } }, deps)
 *   // → attempt 2; the prompt carries the retry reason; the reused worktree was reset first
 * @example // Tirion timed out → { outcome: 'no_proof', attempt: 1, tirionOutcome: 'timeout', reason: 'exit_143', proofFile: null, ... }
 */
export async function reproducerStep(args, deps, ctx) {
  const { issue, scout, judge = null } = args ?? {};
  checkIssueArg(issue);
  if (scout?.outcome !== 'ready') throw new TypeError('scout must be a ready scout output');
  if (judge !== null && (!isPlainObject(judge) || judge.retry !== true)) throw new TypeError('judge must be null or ask for a retry');
  const attempt = judge === null ? 1 : checkAttemptOf(judge, 'judge') + 1;
  if (attempt > MAX_ATTEMPTS) throw new TypeError(`attempt ${attempt} exceeds ${MAX_ATTEMPTS}`);
  const retryReason = judge === null ? null : String(judge.reason ?? '');
  const { config, tools, run } = deps;
  const runOpt = run ? { run } : {};
  const base = { attempt, retryReason, proofFile: null, proofSha256: null, tirionOutcome: null, costUsd: 0, modelRequests: null };
  const noProof = (reason, extra = {}) => ({
    ...base, ...extra, outcome: 'no_proof', reason,
    summary: `no_proof attempt ${attempt}: ${clip(reason)}${requestsTag(extra.modelRequests)}`,
  });

  const proofFile = savedProofPath(config.cacheDir, issue, config.nightId, attempt);
  if (await isNonEmptyFile(proofFile)) {
    const proofSha256 = sha256(await readFile(proofFile, 'utf8'));
    return {
      ...base, outcome: 'written', proofFile, proofSha256, tirionOutcome: 'reused', reason: null,
      summary: `written attempt ${attempt} (saved proof reused)`,
    };
  }

  const prepared = await tools.prepareWorktree({ forkDir: config.forkDir, workRoot: config.workRoot, issue, ...runOpt });
  if (prepared.outcome === 'failed') return noProof(`worktree_failed:${prepared.step}`);
  if (prepared.outcome === 'reused') {
    const reset = await tools.resetWorktree({ dir: prepared.dir, ...runOpt });
    if (reset.outcome !== 'clean') return noProof(`worktree_dirty:${reset.reason}`);
  }
  const notFoundValues = Array.isArray(judge?.notFound) ? judge.notFound : [];
  const sonarFindings = Array.isArray(judge?.sonarFindings) ? judge.sonarFindings : [];
  const lintFindings = Array.isArray(judge?.lintFindings) ? judge.lintFindings : [];
  const crashErrors = Array.isArray(judge?.crashErrors) ? judge.crashErrors : [];
  const prompt = tools.buildReproducerPrompt({
    issue: scout.issue, reportedVersion: scout.reportedVersion, latestVersion: scout.latestVersion, retryReason, tz: scout.tz,
    zones: Array.isArray(scout.zones) && scout.zones.length > 0 ? scout.zones : [scout.tz], notFoundValues, sonarFindings,
    lintFindings, crashErrors, lesson: isPlainObject(scout.lesson) ? toPlainJson(scout.lesson) : null,
  });
  const hooks = config.guardHook ? {
    hooksConfig: hooksConfigFor({
      role: 'reproducer', issue, worktree: prepared.dir, logFile: refusalsFileFor(config.root, config.nightId),
      allowed: ['proof.test.cjs'], nodeExe: config.nodeExe,
    }),
  } : {};
  const result = await tools.runTirion({
    role: 'reproducer', issue, nightId: config.nightId, cwd: prepared.dir, prompt, model: config.reproducerModel,
    providerProfile: config.providerProfile, timeoutSec: config.reproducerTimeoutSec,
    maxRequests: config.reproducerMaxRequests, costCapUsd: config.costCapUsd, tirionExe: config.tirionExe,
    signal: ctx?.signal, ...hooks,
  });
  const spent = { costUsd: costOf(result), modelRequests: Number.isInteger(result?.modelRequests) ? result.modelRequests : null };
  const parsed = tools.parseReproducerResult({ result, cwd: prepared.dir });
  if (parsed.outcome !== 'written') return noProof(parsed.reason ?? parsed.outcome, { ...spent, tirionOutcome: parsed.outcome });

  await mkdir(path.dirname(proofFile), { recursive: true });
  const temp = `${proofFile}.${process.pid}.tmp`;
  try {
    await copyFile(parsed.proofPath, temp);
    await renameWithRetry(temp, proofFile);
  } finally {
    await rm(temp, { force: true });
  }
  const proofSha256 = sha256(await readFile(proofFile, 'utf8'));
  return {
    ...base, ...spent, outcome: 'written', proofFile, proofSha256, tirionOutcome: 'written', reason: null,
    summary: `written attempt ${attempt}${requestsTag(spent.modelRequests)}`,
  };
}

/**
 * check_test (code): the weak-test gate, run before the Examiner so a weak test never reaches the Sceptic.
 *   1. tools.checkProofSource(<proof text>) not ok → ok false, reasons 'unsafe_proof:<code>' each, latest null; the proof
 *      is NOT run.
 *   2. tools.installVersion({ version: latestVersion, cacheDir }); not 'installed'/'cached' → throws (an install
 *      problem is not the test's fault; the step's retry runs it again).
 *   3. tools.runRepro({ testFile: proofFile, versionDir, expectedVersion: latestVersion, tz }) on today's version, once
 *      per zone of scout.zones (or [scout.tz]), in that order (the issue's zones first, the base zone scout.tz last).
 *      The base zone's run is `latest` (the last zone's when scout.tz is not in the list).
 *   4. tools.checkFormatPlugin(<proof text>): a format string parsed without customParseFormat makes the test weak,
 *      because it fails whatever dayjs does (#2382).
 *   5. tools.checkTest({ issueText: title + '\n' + body, assertions: <the base zone's run's assertions>,
 *      source: <proof text> }): a true or false counts when its assertion's inputs come from the issue (#929).
 *   ok = the base zone's run did not crash and both checks are ok. reasons = ['crashed_latest:<run reason>'] when it
 *   crashed, then checkFormatPlugin's ('missing_plugin:customParseFormat'), then checkTest's reasons. A test with some
 *   values from the issue and some not is ok; notFound goes to the Sceptic. A crash in an issue zone is kept in latestRuns but does not make the test weak.
 * @param {{ issue: number, scout: object, rep: object }} args  rep: reproducerStep's output with outcome 'written'.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ ok: boolean, attempt: number, reasons: string[], latest: object|null, latestRuns: object[],
 *   checked: Array<{ method: string, value: string|number|boolean, found: boolean }>, notFound: Array<string|number|boolean>,
 *   summary: string }>}  notFound: checkTest's (the distinct asserted values the issue does not write; [] when the
 *   proof was not run).
 *   latest: the base zone's run on latestVersion as { kind: 'repro', attempt, version, outcome, reason, tz,
 *   tzOffsetMinutes, tests, failures, zone } (zone: the zone asked for; tz: the child's resolved zone). latestRuns: one
 *   such summary per zone, in zone order (the Examiner reuses them); [] when the proof was not run. summary: 'ok latest
 *   <base outcome>' (plus ' (<zone> <outcome>, ...)' for the issue's zones, in order, and ', <n> not in the issue' when
 *   notFound is not empty: only the count, because the summary goes into the PR description) or 'weak <reasons joined
 *   by ,>'.
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt or not 'written'.
 * @throws {Error} the latest version could not be installed ('install_failed:<version>:<reason>').
 * @example await checkTestStep({ issue: 929, scout, rep }, deps)
 *   // → { ok: true, attempt: 1, reasons: [], latest: { kind: 'repro', version: '1.11.13', outcome: 'failed_assertion', ... }, checked: [...], summary: 'ok latest failed_assertion' }
 * @example // expected value made up → { ok: false, reasons: ['expected_not_in_issue'], summary: 'weak expected_not_in_issue', ... }
 * @example // expects 30 (in the issue) and 31 (not) → { ok: true, reasons: [], notFound: [31], summary: 'ok latest failed_assertion, 1 not in the issue', ... }
 * @example // dayjs('230701', 'YYMMDD') without the plugin → { ok: false, reasons: ['missing_plugin:customParseFormat'], summary: 'weak missing_plugin:customParseFormat', ... }
 * @example // proof requires 'fs' → { ok: false, reasons: ['unsafe_proof:require_not_allowed'], latest: null, checked: [], ... }
 */
export async function checkTestStep(args, deps) {
  const { issue, scout, rep } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  if (rep.outcome !== 'written' || !isAbsolute(rep.proofFile)) throw new TypeError('rep must be a written reproducer output');
  const { config, tools } = deps;
  const weak = (reasons, latest = null, checked = [], latestRuns = [], notFound = []) => ({
    ok: false, attempt, reasons, latest, latestRuns, checked, notFound, summary: `weak ${reasons.join(',')}`,
  });
  const source = await readFile(rep.proofFile, 'utf8');
  const screen = tools.checkProofSource(source);
  if (!screen.ok) return weak(screen.reasons.map((r) => `unsafe_proof:${r}`));

  const version = scout.latestVersion;
  const installed = await tools.installVersion({ version, cacheDir: config.cacheDir });
  if (installed.outcome !== 'installed' && installed.outcome !== 'cached') {
    throw new Error(`install_failed:${version}:${installed.reason}`);
  }
  const zones = zonesOf(scout);
  const runs = [];
  for (const zone of zones) {
    runs.push(await tools.runRepro({ testFile: rep.proofFile, versionDir: installed.dir, expectedVersion: version, tz: zone }));
  }
  const latestRuns = runs.map((r, i) => runSummary(r, version, attempt, zones[i]));
  const base = baseIndexOf(zones, scout.tz);
  const run = runs[base];
  const latest = latestRuns[base];
  const check = tools.checkTest({ issueText: `${scout.issue.title}\n${scout.issue.body}`, assertions: run.assertions ?? [], source });
  const plugin = tools.checkFormatPlugin(source);
  const notFound = Array.isArray(check.notFound) ? check.notFound : [];
  const reasons = [...(run.outcome === 'crashed' ? [`crashed_latest:${run.reason}`] : []), ...plugin.reasons, ...check.reasons];
  if (reasons.length > 0) return weak(reasons, latest, check.checked, latestRuns, notFound);
  const others = latestRuns.filter((_, i) => i !== base).map((r) => `${r.zone} ${r.outcome}`);
  return {
    ok: true, attempt, reasons: [], latest, latestRuns, checked: check.checked, notFound,
    summary: `ok latest ${run.outcome}${others.length ? ` (${others.join(', ')})` : ''}`
      + `${notFound.length > 0 ? `, ${notFound.length} not in the issue` : ''}`,
  };
}

/**
 * Saved fix-search probes for one proof in one zone: `<cacheDir>/probes/issue-<n>-<first 12 hex of the proof's
 * sha256>.json` in UTC (or with no zone given), else `...-<12 hex>-<zone with every character other than a letter,
 * digit or '-' as '_'>.json` (outcomes differ by zone). Pure.
 * @example probeFilePath('C:\\c', 1272, 'ab'.repeat(32), 'America/New_York')  // → 'C:\\c\\probes\\issue-1272-abababababab-America_New_York.json'
 */
export function probeFilePath(cacheDir, issue, proofSha256, zone) {
  const suffix = zone === undefined || zone === 'UTC' ? '' : `-${String(zone).replace(/[^A-Za-z0-9-]/g, '_')}`;
  return path.join(cacheDir, 'probes', `issue-${issue}-${String(proofSha256).slice(0, 12)}${suffix}.json`);
}

async function loadSavedProbes(file) {
  const data = await readJsonOr(file, {});
  const saved = isPlainObject(data?.saved) ? data.saved : {};
  return Object.fromEntries(Object.entries(saved).filter(([, outcome]) => PROBE_OUTCOMES.includes(outcome)));
}

const GATE_OFF = 'gate_off';

/**
 * open_pr (code): publishes a strong proof as a regression test PR in the fork, so SonarQube can judge it before it
 * proves anything (PLAN.md Phase 3 "Flow with the gate").
 *   - config.gate false → { ready: true, outcome: 'skipped', reason: 'gate_off', zone: null } (nothing published).
 *   - The zone: the Examiner's rule (examinerStep step 1, the same code), run here because the PR opens before the
 *     Examiner: the reported version runs zone by zone (tools.installVersion, tools.runRepro; reported === latest uses
 *     check_test's latestRuns) and the first failed_assertion wins, else the base zone scout.tz. So the fork test runs
 *     in the zone the record will name.
 *   - tools.toForkTest({ source: <proof text>, issue, tz: zone }) not ok → ready false, outcome 'not_converted', reason
 *     'fork_test:<module>'. For a zone other than 'UTC' the test sets TZ itself (fork_test.js's zone block).
 *   - tools.lintForkTest({ text, path, forkDir, nodeExe, run? }) formats it with the fork's own ESLint. Errors left →
 *     ready false, outcome 'lint_failed', reason 'fork_lint', lintFindings: its errors (first 10) as { rule, line,
 *     message }, line counted in the proof (ESLint's line - bodyStartLine + 1; null when it is not inside the proof,
 *     e.g. in the code-written head). The judge counts that as a weak test and the Reproducer sees the findings.
 *   - Otherwise the formatted file is written at <workRoot>/issue-<n>/<its path> and tools.openPr({ issue, kind:
 *     'test', nightId: config.nightId (branch nightshift/<nightId>/issue-<n>-test), worktree, paths: [its path], title: 'test: reproduce dayjs issue <n> (Still Broken?)', body:
 *     buildPrBody({ issue, kind: 'test', summary: check.summary, chainHead: deps.chainHead() }), tirionExe, token,
 *     fetch, forkRepo, run? }). ready = its outcome is not 'refused'.
 * @param {{ issue: number, scout: object, rep: object, check: object }} args  check: an ok check_test output of rep's
 *   attempt.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ attempt: number, ready: boolean,
 *   outcome: 'skipped'|'not_converted'|'lint_failed'|'opened'|'updated'|'merged_already'|'refused',
 *   number: number|null, url: string|null, headSha: string|null, branch: string|null, path: string|null,
 *   zone: string|null, lintFindings: Array<{ rule: string, line: number|null, message: string }>,
 *   reason: string|null, summary: string }>}  zone: the zone the fork test runs in (null when skipped). lintFindings:
 *   [] unless 'lint_failed'. summary: openPr's, or '<outcome> <reason>' ('lint_failed fork_lint:<rules joined by ,>').
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt; check missing, of another attempt or
 *   not ok. installVersion (reported version not installed: base zone, no throw), lintForkTest's and openPr's errors
 *   pass through (the step's retry runs it again).
 * @example await openPrStep({ issue: 929, scout, rep, check }, deps)  // → { attempt: 1, ready: true, outcome: 'opened', number: 14, zone: 'UTC', ... }
 * @example // #1272, zones ['America/New_York', 'UTC'], 1.9.7 fails in New York → zone 'America/New_York'; the PR's
 *   // test sets TZ in beforeAll, so the fork's UTC CI runs it in New York
 * @example // a proof using `let` for a value never reassigned is fixed; an unused variable is left →
 *   // { ready: false, outcome: 'lint_failed', reason: 'fork_lint', lintFindings: [{ rule: 'no-unused-vars', line: 4, message: "'x' is ..." }], ... }
 */
export async function openPrStep(args, deps) {
  const { issue, rep } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  const check = sameAttempt(args.check, attempt);
  if (!check?.ok) throw new TypeError('check must be an ok check_test output of the same attempt');
  const { config, tools, run, chainHead } = deps;
  const none = { number: null, url: null, headSha: null, branch: null, path: null, lintFindings: [] };
  if (!config.gate) {
    return { attempt, ready: true, outcome: 'skipped', ...none, zone: null, reason: GATE_OFF, summary: `skipped ${GATE_OFF}` };
  }
  const { tz: zone } = await chooseVerdictZone({ scout: args.scout, rep, check, attempt }, deps);
  const converted = tools.toForkTest({ source: await readFile(rep.proofFile, 'utf8'), issue, tz: zone });
  if (!converted.ok) {
    const reason = `fork_test:${converted.module}`;
    return { attempt, ready: false, outcome: 'not_converted', ...none, zone, reason, summary: `not_converted ${reason}` };
  }
  const linted = await tools.lintForkTest({
    text: converted.text, path: converted.path, forkDir: config.forkDir, nodeExe: config.nodeExe, ...(run ? { run } : {}),
  });
  if (!linted.ok) {
    const lintFindings = proofLintFindings(linted.errors, converted.bodyStartLine);
    const rules = [...new Set(lintFindings.map((f) => f.rule))].join(',');
    return {
      attempt, ready: false, outcome: 'lint_failed', ...none, path: converted.path, zone, lintFindings, reason: 'fork_lint',
      summary: `lint_failed fork_lint:${rules}`,
    };
  }
  const worktree = path.join(config.workRoot, `issue-${issue}`);
  const target = path.join(worktree, ...converted.path.split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, linted.text, 'utf8');
  const opened = await tools.openPr({
    issue, kind: 'test', nightId: config.nightId, worktree, paths: [converted.path],
    title: `test: reproduce dayjs issue ${issue} (Still Broken?)`,
    body: buildPrBody({ issue, kind: 'test', summary: String(check.summary ?? ''), chainHead: chainHead() ?? null }),
    tirionExe: config.tirionExe, token: config.token, fetch: config.fetch, forkRepo: config.forkRepo, ...(run ? { run } : {}),
  });
  return {
    attempt, ready: opened.outcome !== 'refused', outcome: opened.outcome, number: opened.number, url: opened.url,
    headSha: opened.headSha, branch: opened.branch, path: converted.path, zone, lintFindings: [], reason: opened.reason,
    summary: opened.summary,
  };
}

/**
 * The fork's lint errors as the Reproducer reads them: first 10, { rule, line, message }, line counted in the proof
 * (ESLint's line - bodyStartLine + 1), null when the line is not inside the proof. Shared with fix_pr.
 */
export function proofLintFindings(errors, bodyStartLine) {
  return (Array.isArray(errors) ? errors : []).slice(0, 10).map((e) => {
    const line = Number.isInteger(e?.line) && Number.isInteger(bodyStartLine) ? e.line - bodyStartLine + 1 : null;
    return { rule: String(e?.rule ?? 'unknown'), line: line !== null && line > 0 ? line : null, message: String(e?.message ?? '') };
  });
}

/**
 * sonar_gate (code): reads SonarQube's verdict on the test PR's exact head commit (tools.sonarGate; never a model's
 * word). ok only for 'passed': the gate is OK and the PR has no open issue.
 *   - pr outcome 'skipped' (gate off) → { ok: true, outcome: 'skipped', reason: 'gate_off' }.
 *   - Otherwise tools.sonarGate({ projectKey: sonarProjectKey, pullRequest: pr.number, headSha: pr.headSha, token:
 *     sonarToken, fetch, now, sleep?, timeoutMs: gateTimeoutMs, intervalMs: gateIntervalMs }).
 * @param {{ issue: number, pr: object }} args  pr: openPrStep's output with ready true.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ attempt: number, ok: boolean, outcome: 'passed'|'failed'|'timeout'|'skipped', reason: string,
 *   gateStatus: string|null, analysedSha: string|null, issueCount: number, rules: string[],
 *   findings: Array<{ rule: string, line: number|null, message: string }>, summary: string }>}
 *   rules: the distinct rules of the issues, in order; findings: the first 10 issues (for the Reproducer's retry).
 * @throws {TypeError} issue not a positive integer; pr without a valid attempt, or not ready. sonarGate's errors
 *   (unauthorized, malformed) pass through.
 * @example await sonarGateStep({ issue: 4, pr }, deps)
 *   // → { attempt: 1, ok: false, outcome: 'failed', reason: 'new_issues', rules: ['javascript:S2699'], findings: [{ rule: 'javascript:S2699', line: 3, message: 'Add at least one assertion to this test case.' }], ... }
 */
export async function sonarGateStep(args, deps) {
  const { issue, pr } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(pr, 'pr');
  const skipped = { attempt, ok: true, outcome: 'skipped', reason: GATE_OFF, gateStatus: null, analysedSha: null, issueCount: 0 };
  if (pr.outcome === 'skipped') return { ...skipped, rules: [], findings: [], summary: `skipped ${GATE_OFF}` };
  if (pr.ready !== true || !isPositiveInt(pr.number)) throw new TypeError('pr must be a ready open_pr output');
  const { config, tools, now, sleep } = deps;
  const gate = await tools.sonarGate({
    projectKey: config.sonarProjectKey, pullRequest: pr.number, headSha: pr.headSha, token: config.sonarToken,
    fetch: config.fetch, now, ...(sleep ? { sleep } : {}), timeoutMs: config.gateTimeoutMs, intervalMs: config.gateIntervalMs,
  });
  const issues = Array.isArray(gate.issues) ? gate.issues : [];
  return {
    attempt, ok: gate.outcome === 'passed', outcome: gate.outcome, reason: gate.reason, gateStatus: gate.gateStatus ?? null,
    analysedSha: gate.analysedSha ?? null, issueCount: Number.isInteger(gate.issueCount) ? gate.issueCount : issues.length,
    rules: [...new Set(issues.map((i) => i.rule))],
    findings: issues.slice(0, 10).map((i) => ({ rule: i.rule, line: i.line ?? null, message: String(i.message ?? '') })),
    summary: gate.summary,
  };
}

/**
 * publish (code): what happens to the test PR once the verdict is final. Only regression tests auto-merge, and only
 * after CI and the gate pass (AGENTS.md); a still-broken test stays open (red CI shows the bug); a PR that proves
 * nothing is closed.
 *   - gate off or judge not final → outcome 'none' (reason 'gate_off' or 'not_final').
 *   - no ready PR of the judge's attempt (the final pass stopped before one, e.g. weak or lint_failed) →
 *     tools.closeStalePr({ issue, kind: 'test', nightId, token, fetch, forkRepo }): the PR an earlier pass left open on
 *     this issue and night's branch holds a test that was thrown out. 'closed' → outcome 'closed', reason 'stale_pr'
 *     (summary 'closed #<number> stale_pr'); 'none' → outcome 'none', reason 'no_pr'.
 *   - verdict 'already_fixed' with this attempt's gate passed → tools.mergeRegressionPr({ number, headSha, gate:
 *     { outcome, analysedSha }, token, fetch, forkRepo, now, sleep?, timeoutMs: mergeTimeoutMs }) → outcome its
 *     outcome ('merged' or 'refused'); after a merge, tools.sonarCoverage({ projectKey, pullRequest, token: sonarToken,
 *     fetch }) for the coverage change (its error or 'unavailable' → coverage null).
 *   - verdict 'still_broken' → 'left_open'.
 *   - any other final verdict, or a gate that did not pass → tools.closePr({ number, token, fetch, forkRepo }) →
 *     'closed' ('merged' when it was already merged).
 * @param {{ issue: number, judge: object, pr: object|null, gate: object|null }} args
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ outcome: 'none'|'merged'|'refused'|'left_open'|'closed', reason: string|null,
 *   merge: { outcome: string, reason: string|null }|null, coverage: { before: number, after: number, change: number }|null,
 *   summary: string }>}  summary: '<outcome> #<number>' plus ' <reason>' when there is one, or 'none <reason>'.
 * @throws {TypeError} issue not a positive integer. Tool errors pass through (e.g. 'github_http:502:pull'), so the
 *   step's retry runs it again; every path is safe to rerun.
 * @example // pass 1 opened #12, pass 2 was lint_failed → { outcome: 'closed', reason: 'stale_pr', merge: null, coverage: null, summary: 'closed #12 stale_pr' }
 */
export async function publishStep(args, deps) {
  const { issue, judge } = args ?? {};
  checkIssueArg(issue);
  const { config, tools, now, sleep } = deps;
  const none = (reason) => ({ outcome: 'none', reason, merge: null, coverage: null, summary: `none ${reason}` });
  if (!config.gate) return none(GATE_OFF);
  if (!isPlainObject(judge) || judge.final !== true) return none('not_final');
  const pr = sameAttempt(args.pr, judge.attempt);
  const gate = sameAttempt(args.gate, judge.attempt);
  const github = { token: config.token, fetch: config.fetch, forkRepo: config.forkRepo };
  if (!pr?.ready || !isPositiveInt(pr.number)) {
    const stale = await tools.closeStalePr({ ...github, issue, kind: 'test', nightId: config.nightId });
    if (stale.outcome !== 'closed') return none('no_pr');
    return { outcome: 'closed', reason: 'stale_pr', merge: null, coverage: null, summary: `closed #${stale.number} stale_pr` };
  }
  const done = (outcome, reason, merge = null, coverage = null) => ({
    outcome, reason, merge, coverage, summary: `${outcome} #${pr.number}${reason ? ` ${reason}` : ''}`,
  });
  if (judge.verdict === 'already_fixed' && gate?.ok === true && gate.outcome === 'passed') {
    const merged = await tools.mergeRegressionPr({
      ...github, number: pr.number, headSha: pr.headSha, gate: { outcome: gate.outcome, analysedSha: gate.analysedSha },
      now, ...(sleep ? { sleep } : {}), timeoutMs: config.mergeTimeoutMs,
    });
    let coverage = null;
    if (merged.outcome === 'merged') {
      try {
        const cov = await tools.sonarCoverage({ projectKey: config.sonarProjectKey, pullRequest: pr.number, token: config.sonarToken, fetch: config.fetch });
        coverage = cov.outcome === 'ok' ? { before: cov.before, after: cov.after, change: cov.change } : null;
      } catch {
        coverage = null;
      }
    }
    return done(merged.outcome, merged.reason, { outcome: merged.outcome, reason: merged.reason }, coverage);
  }
  if (judge.verdict === 'still_broken' && gate?.ok === true) return done('left_open', null);
  const closed = await tools.closePr({ ...github, number: pr.number });
  return done(closed.outcome, gate?.ok === true ? null : 'gate_not_passed');
}

/** Runs the proof on one version in one zone: { installed, run } (run null when the version did not install). */
function proofRunner(rep, deps) {
  const { config, tools } = deps;
  return async (version, zone) => {
    const installed = await tools.installVersion({ version, cacheDir: config.cacheDir });
    if (installed.outcome !== 'installed' && installed.outcome !== 'cached') return { installed, run: null };
    return { installed, run: await tools.runRepro({ testFile: rep.proofFile, versionDir: installed.dir, expectedVersion: version, tz: zone }) };
  };
}

/**
 * The verdict zone rule (PLAN.md Phase 3 fix 1), shared by open_pr and the Examiner so both pick the same zone: the
 * proof runs on the reported version zone by zone (the issue's zones first, the base last) and the first
 * failed_assertion wins, else the base. See examinerStep step 1 for the details.
 * @returns {Promise<{ zones: string[], base: number, chosen: number, tz: string, tried: object[], latestRuns: object[]|null,
 *   notes: string[] }>}
 */
async function chooseVerdictZone({ scout, rep, check, attempt }, deps) {
  const { reportedVersion, latestVersion } = scout;
  const allZones = zonesOf(scout);
  const latestRuns = Array.isArray(check.latestRuns) && check.latestRuns.length === allZones.length ? check.latestRuns : null;
  const zones = latestRuns ? allZones : [scout.tz];
  const base = baseIndexOf(zones, scout.tz);
  const notes = [];
  const runOn = proofRunner(rep, deps);
  const tried = [];
  if (reportedVersion === latestVersion) {
    for (let i = 0; i < zones.length; i += 1) {
      tried.push({ ...(latestRuns ? latestRuns[i] : check.latest) });
      if (tried.at(-1).outcome === 'failed_assertion' || !latestRuns) break;
    }
  } else {
    for (const zone of zones) {
      const { installed, run } = await runOn(reportedVersion, zone);
      if (!run) {
        notes.push(`install_failed:${reportedVersion}:${installed.outcome}`);
        break;
      }
      tried.push(runSummary(run, reportedVersion, attempt, zone));
      if (run.outcome === 'failed_assertion') break;
    }
  }
  const hit = tried.findIndex((r) => r.outcome === 'failed_assertion');
  const chosen = hit === -1 ? base : hit;
  return { zones, base, chosen, tz: zones[chosen], tried, latestRuns, notes };
}

/**
 * Examiner (code): runs the proof on the reported version (today's run comes from check_test), searches for the first
 * fixed version. Verdicts stay at version level here: the fixing commit comes from the bisect pass and duplicates from the
 * duplicate check, both the morning after, so duplicateOf, commit and failingLine are always null.
 *   1. The zone (PLAN.md Phase 3 fix 1; the same code as open_pr's zone, so the fork test and the record agree): the
 *      proof runs on the reported version in each zone of scout.zones (or
 *      [scout.tz]) in order, the issue's zones first and the base zone scout.tz last, and the first zone where that
 *      run is failed_assertion is used; when none is, the base zone. When check_test's latestRuns is missing or does
 *      not have one run per zone (an output from before zones), only the base zone [scout.tz] is used.
 *      reported === latest → the reported runs are check_test's latestRuns (its latest when latestRuns is missing).
 *      Otherwise tools.installVersion(reported) once per zone tried; not 'installed'/'cached' → stop, reported run
 *      null, zone the base, and a note 'install_failed:<version>:<outcome>' (the judge then gets 'reported_not_run');
 *      else tools.runRepro per zone, stopping at the first failed_assertion.
 *      latest = check_test's latestRuns entry of that zone (its latest when missing). tz = that zone.
 *   2. Only when the reported run is failed_assertion, the latest passed and reported < latest: tools.findFixVersion
 *      over tools.npmVersions().versions with a probe that installs a version (not installed → 'install_failed') and
 *      runs the proof in that zone (its outcome). Probes are saved after each one to probeFilePath(cacheDir, issue,
 *      proofSha256, zone),
 *      as { issue, proofSha256, saved: { <version>: <outcome> } }, and passed back as `saved`, so a rerun of the step
 *      after a crash repeats no probe. A saved file for another proof is never read (the name holds the proof's hash).
 * @param {{ issue: number, scout: object, rep: object, check: object }} args  check: checkTestStep's output for the
 *   same attempt, with ok true.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ attempt: number, reported: object|null, latest: object, fixVersion: string|null,
 *   fixSearch: null|{ outcome: 'found'|'not_monotonic'|'crashed'|'install_failed', lastBad: string, firstGood: string,
 *     probes: Array<{ version: string, outcome: string, saved: boolean }> }, duplicateOf: null, commit: null,
 *   failingLine: null, level: 'version', tz: string, zoneRuns: object[], notes: string[], summary: string }>}
 *   reported / latest: run summaries as in check_test, in the chosen zone. zoneRuns: the reported runs of every other
 *   zone tried, in zone order (not chosen; with no zone failing that is every issue zone; [] with one zone). summary: 'reported <outcome|not_run>, latest <outcome>' plus
 *   ', fix <version>' when found, and ', zone <tz>' when tz is not the base zone.
 * @example // #1272, zones ['America/New_York', 'UTC']: the proof fails in UTC on both versions; in America/New_York it
 *   // fails on 1.9.7 and passes today → tz 'America/New_York', fixVersion found by probes run in America/New_York,
 *   // summary 'reported failed_assertion, latest passed, fix 1.10.5, zone America/New_York'
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt; check missing, of another attempt or
 *   not ok. Errors of the tools (e.g. npm unreachable with no cache) pass through, so the step's retry runs again.
 * @example await examinerStep({ issue: 929, scout, rep, check }, deps)
 *   // reported 1.8.28 failed_assertion, latest 1.11.13 passed, probes 1.10.x …
 *   // → { attempt: 1, reported: {...}, latest: {...}, fixVersion: '1.10.5', fixSearch: { outcome: 'found', ... },
 *   //     duplicateOf: null, commit: null, failingLine: null, level: 'version', notes: [], summary: 'reported failed_assertion, latest passed, fix 1.10.5' }
 * @example // both versions fail → fixVersion null, fixSearch null, summary 'reported failed_assertion, latest failed_assertion'
 */
export async function examinerStep(args, deps) {
  const { issue, scout, rep } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  const check = sameAttempt(args.check, attempt);
  if (!check?.ok || !isPlainObject(check.latest)) throw new TypeError('check must be an ok check_test output of the same attempt');
  const { config, tools, now } = deps;
  const { reportedVersion, latestVersion } = scout;
  const runOn = proofRunner(rep, deps);
  const { base, chosen, tz, tried, latestRuns, notes } = await chooseVerdictZone({ scout, rep, check, attempt }, deps);
  const reported = tried[chosen] ?? null;
  const zoneRuns = tried.filter((_, i) => i !== chosen);
  const latest = latestRuns ? latestRuns[chosen] : check.latest;

  let fixVersion = null;
  let fixSearch = null;
  if (reported?.outcome === 'failed_assertion' && latest.outcome === 'passed'
    && compareVersions(reportedVersion, latestVersion) < 0) {
    const file = probeFilePath(config.cacheDir, issue, rep.proofSha256, tz);
    let saved = await loadSavedProbes(file);
    const npm = await tools.npmVersions({ fetch: config.fetch, cacheDir: config.cacheDir, now });
    const probe = async (version) => {
      const { run } = await runOn(version, tz);
      return { outcome: run ? run.outcome : 'install_failed' };
    };
    const onProbe = async (version, outcome) => {
      saved = { ...saved, [version]: outcome };
      await writeJsonAtomically(file, { issue, proofSha256: rep.proofSha256, saved });
    };
    const found = await tools.findFixVersion({
      versions: npm.versions, reported: reportedVersion, latest: latestVersion, probe, saved, onProbe,
    });
    fixVersion = found.fixVersion;
    fixSearch = { outcome: found.outcome, lastBad: found.lastBad, firstGood: found.firstGood, probes: found.probes };
    if (found.outcome !== 'found') notes.push(`fix_search:${found.outcome}:after ${found.lastBad}, by ${found.firstGood}`);
  }

  const summary = [
    `reported ${reported?.outcome ?? 'not_run'}`, `latest ${latest.outcome}`,
    ...(fixVersion ? [`fix ${fixVersion}`] : []),
    ...(chosen === base ? [] : [`zone ${tz}`]),
  ].join(', ');
  return {
    attempt, reported, latest, fixVersion, fixSearch, duplicateOf: null, commit: null, failingLine: null, level: 'version',
    tz, zoneRuns, notes, summary,
  };
}

/**
 * Sceptic (Tirion, another model, read-only): sees ONLY the issue and the proof source, and can veto the proof.
 * It is skipped (no Tirion call) when its answer can't change the outcome: when
 * tools.decideVerdict({ reported, latest, fixVersion, duplicateOf, vetoed: false, attempt: 1, maxAttempts: 2 }) on the
 * Examiner's results is not final (unsettled either way) or is 'duplicate' (the duplicate rule comes before the veto).
 * Otherwise tools.runTirion({ role: 'sceptic', issue, nightId, cwd: <workRoot>/issue-<n>-sceptic (an empty folder, created),
 * prompt: tools.buildScepticPrompt({ issue: scout.issue, testSource, tz: scout.tz, zones: scout.zones (or [scout.tz]),
 * verdictZone: exam.tz (the zone the Examiner's verdict came from; scout.tz when exam.tz is missing), notInIssue: the
 * same attempt's check.notFound ([] when check is missing or has none) }),
 * schema: SCEPTIC_SCHEMA, model: scepticModel,
 * providerProfile, timeoutSec: scepticTimeoutSec, maxRequests: scepticMaxRequests, costCapUsd, tirionExe, signal })
 * and tools.parseScepticResult. When that gives no valid answer (timeout, failed, schema_invalid), the same call is made
 * once more (SCEPTIC_TRIES 2, same session; not when signal is already aborted). Still no valid answer → outcome is
 * the last call's, veto false, mistakenReport false, reason 'sceptic_<outcome>:<reason>'. A failure is never a veto (#1137 lost its retry to
 * one) and never a pass: the judge sees the outcome and ends the issue as could_not_reproduce 'sceptic_failed'.
 * @param {{ issue: number, scout: object, rep: object, exam: object, check?: object|null }} args  exam: examinerStep's
 *   output, same attempt; check: checkTestStep's output.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @param {{ signal?: AbortSignal }} [ctx]
 * @returns {Promise<{ attempt: number, skipped: boolean, outcome: 'ok'|'timeout'|'failed'|'schema_invalid'|'skipped',
 *   mistakenReport: boolean, veto: boolean, reason: string, costUsd: number, modelRequests: number|null, summary: string }>}
 *   mistakenReport: the Sceptic's answer, true only for a valid answer that says so; it changes neither the veto nor the summary.
 *   skipped: outcome 'skipped', mistakenReport false, veto false, reason 'not_needed:<decideVerdict reason>', costUsd 0. costUsd and
 *   modelRequests are summed over the calls made (modelRequests null when no call reported any).
 *   summary: 'skipped <reason>', 'veto: <reason>', 'no veto: <reason>' or 'no answer: <reason>' (both calls failed;
 *   reason clipped to 300 characters), then requestsTag(modelRequests) for a Tirion call.
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt; exam missing or of another attempt.
 * @example await scepticStep({ issue: 929, scout, rep, exam }, deps, { signal })
 *   // → { attempt: 1, skipped: false, outcome: 'ok', mistakenReport: false, veto: false, reason: 'Faithful to the report.', costUsd: 0.05, ... }
 * @example // latest crashed → { skipped: true, outcome: 'skipped', mistakenReport: false, veto: false, reason: 'not_needed:crashed_latest', costUsd: 0, ... }
 * @example // the first call fails, the second answers → as if only the second had run, with both calls' cost
 * @example // Tirion timed out twice → { outcome: 'timeout', mistakenReport: false, veto: false, reason: 'sceptic_timeout:exit_143', summary: 'no answer: sceptic_timeout:exit_143', ... }
 */
export async function scepticStep(args, deps, ctx) {
  const { issue, scout, rep } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  const exam = sameAttempt(args.exam, attempt);
  if (!exam) throw new TypeError('exam must be an examiner output of the same attempt');
  const { config, tools } = deps;
  const pre = tools.decideVerdict({
    reported: exam.reported, latest: exam.latest, fixVersion: exam.fixVersion, duplicateOf: exam.duplicateOf,
    vetoed: false, attempt: 1, maxAttempts: MAX_ATTEMPTS,
  });
  if (!pre.final || pre.verdict === 'duplicate') {
    const reason = `not_needed:${pre.reason}`;
    return {
      attempt, skipped: true, outcome: 'skipped', mistakenReport: false, veto: false, reason, costUsd: 0, modelRequests: null,
      summary: `skipped ${reason}`,
    };
  }
  const cwd = path.join(config.workRoot, `issue-${issue}-sceptic`);
  await mkdir(cwd, { recursive: true });
  const testSource = await readFile(rep.proofFile, 'utf8');
  const check = sameAttempt(args.check, attempt);
  const prompt = tools.buildScepticPrompt({
    issue: scout.issue, testSource, tz: scout.tz, zones: zonesOf(scout),
    verdictZone: typeof exam.tz === 'string' && exam.tz !== '' ? exam.tz : scout.tz,
    notInIssue: Array.isArray(check?.notFound) ? check.notFound : [],
  });
  const spent = { costUsd: 0, modelRequests: null };
  let parsed = null;
  for (let call = 1; call <= SCEPTIC_TRIES; call += 1) {
    const result = await tools.runTirion({
      role: 'sceptic', issue, nightId: config.nightId, cwd, prompt,
      schema: SCEPTIC_SCHEMA, model: config.scepticModel, providerProfile: config.providerProfile,
      timeoutSec: config.scepticTimeoutSec, maxRequests: config.scepticMaxRequests, costCapUsd: config.costCapUsd,
      tirionExe: config.tirionExe, signal: ctx?.signal,
    });
    parsed = tools.parseScepticResult(result);
    spent.costUsd += costOf(result);
    if (Number.isInteger(result?.modelRequests)) spent.modelRequests = (spent.modelRequests ?? 0) + result.modelRequests;
    if (parsed.outcome === 'ok' || ctx?.signal?.aborted === true) break;
  }
  const answered = parsed.outcome === 'ok';
  const veto = answered && parsed.veto;
  const reason = answered ? parsed.reason : `sceptic_${parsed.outcome}:${parsed.reason}`;
  let verb = 'no answer';
  if (answered) verb = veto ? 'veto' : 'no veto';
  return {
    attempt, skipped: false, outcome: parsed.outcome, mistakenReport: answered && parsed.mistakenReport === true, veto, reason, ...spent,
    summary: `${verb}: ${clip(reason)}${requestsTag(spent.modelRequests)}`,
  };
}

/** The Sceptic outcomes that are not an answer: neither a veto nor a pass. */
const SCEPTIC_FAILURES = new Set(['timeout', 'failed', 'schema_invalid']);

/** The distinct expected values a weak check_test (expected_not_in_issue) could not find in the issue. */
function notFoundOf(check) {
  if (!check || check.ok || !Array.isArray(check.reasons) || !check.reasons.includes('expected_not_in_issue')) return [];
  const values = (Array.isArray(check.checked) ? check.checked : [])
    .filter((entry) => isPlainObject(entry) && entry.found === false)
    .map((entry) => entry.value)
    .filter((value) => ['string', 'boolean'].includes(typeof value) || Number.isFinite(value));
  return [...new Set(values)];
}

/**
 * The distinct error messages of this attempt's crashed runs: today's version first (every zone), then the reported version.
 * A failed assertion in a crashed run is not a crash error.
 */
function crashErrorsOf(check, exam) {
  const latest = [...(Array.isArray(check?.latestRuns) ? check.latestRuns : []), check?.latest, exam?.latest];
  const reported = [exam?.reported, ...(Array.isArray(exam?.zoneRuns) ? exam.zoneRuns : [])];
  const messages = [...latest, ...reported]
    .filter((run) => isPlainObject(run) && run.outcome === 'crashed')
    .flatMap((run) => (Array.isArray(run.failures) ? run.failures : []))
    .filter((failure) => failure?.kind !== 'assertion' && isText(failure?.message))
    .map((failure) => failure.message);
  return [...new Set(messages)];
}

/**
 * Judge (code): applies the verdict rules (tools.decideVerdict, never re-implemented here) and decides whether the
 * Reproducer tries again. Only this attempt's outputs count: a loop pass leaves the last pass's check_test, examiner
 * and sceptic outputs in the state, so each is used only when its attempt equals rep.attempt.
 *   - rep not 'written'             → cause 'no_proof:<rep.reason>', decided on no runs (unsettled);
 *   - check_test missing or not ok  → cause 'weak_test:<its reasons joined by ,>', decided on no runs (unsettled);
 *   - this attempt's open_pr is 'lint_failed' → cause 'weak_test:fork_lint' (unsettled): the fork's ESLint left errors,
 *     so its CI would fail before any test runs;
 *   - this attempt's open_pr missing or not ready otherwise → cause 'pr_failed:<its reason, or missing>' (unsettled);
 *   - this attempt's sonar_gate has outcome 'timeout' → cause 'sonar_timeout' (unsettled): SonarQube never judged the test,
 *     so it is not a rejection;
 *   - this attempt's sonar_gate missing or not ok otherwise → cause 'sonar_rejected:<its reason, or missing>' (unsettled): a
 *     verdict counts only when SonarQube passed the test (or the gate is off: its outcome is then 'skipped', ok true);
 *   - this attempt's Sceptic gave no answer (outcome 'timeout', 'failed' or 'schema_invalid', whatever its veto says) →
 *     verdict 'could_not_reproduce', reason 'sceptic_failed', final on any attempt: the test was never reviewed, and a
 *     new test would not fix the Sceptic, so the Reproducer gets no retry (decideVerdict on no runs, as the last
 *     attempt). The runs, tz and fixVersion are still the Examiner's; the detail is in runs' sceptic.reason;
 *   - otherwise decideVerdict({ reported, latest, fixVersion, duplicateOf } from the Examiner, vetoed: sceptic.veto }).
 *   Otherwise attempt = rep.attempt, maxAttempts = MAX_ATTEMPTS (2), so attempt 2 is always final.
 *   reason = the cause when there is one; 'sceptic_veto:<sceptic reason>' for a veto; else decideVerdict's reason.
 *   retry = not final. verdict = decideVerdict's verdict when final, else null.
 *   totalCostUsd = prev.totalCostUsd (when prev is attempt - 1) + rep.costUsd + this attempt's sceptic costUsd.
 *   runs = prev.runs (same rule) + this attempt's { kind: 'attempt', attempt, proof: rep.outcome, reason, retry,
 *     sceptic: { skipped, mistakenReport, veto, reason }|null } (mistakenReport true only when the Sceptic's output has it true; it
 *     never changes the verdict, the reason or the retry) + its repro runs (reported, latest; or check_test's latest run for a
 *     weak test) + { kind: 'fix_search', attempt, ...fixSearch } when one ran. Every entry is plain JSON.
 *   notFound = when this attempt's check_test is not ok and its reasons include 'expected_not_in_issue': the distinct
 *     `value`s of its `checked` entries with found false, in order (strings, finite numbers and booleans only); else [].
 *     reproducerStep shows them to the Reproducer on the retry.
 *   sonarFindings = for a 'sonar_rejected' cause, the gate's findings (else []); reproducerStep shows them too.
 *   lintFindings = for the 'weak_test:fork_lint' cause, open_pr's lintFindings (else []); reproducerStep shows them.
 *   crashErrors = the distinct failures[].message (as recorded, blank ones left out) of this attempt's runs with outcome
 *     'crashed', whatever the reason is, also when the crash is not the cause (e.g. a veto): first the runs on today's version
 *     (check_test's latestRuns in order, or its latest), then those on the reported version (the Examiner's reported, then its
 *     zoneRuns). A failure of kind 'assertion' is not a crash error. [] when no run crashed, or a crash left no message (a
 *     timeout, a file that does not load). reproducerStep shows them to the Reproducer on the retry.
 *   tz = the Examiner's zone when the verdict used its runs, else null. pr = { number, url, headSha, outcome } of this
 *   attempt's ready, published PR (null when there is none or the gate is off); gate = { outcome, reason, rules,
 *   issueCount } of this attempt's sonar_gate (null when it did not run). runs also get, after the attempt entry,
 *   { kind: 'gate', attempt, outcome, reason, rules } when the gate ran, and the Examiner's zoneRuns after its runs.
 * @param {{ issue: number, rep: object, check: object|null, pr: object|null, gate: object|null, exam: object|null,
 *   sceptic: object|null, prev: object|null }} args  prev: the previous pass's judge output, or null.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ attempt: number, retry: boolean, final: boolean, verdict: string|null, reason: string,
 *   fixVersion: string|null, duplicateOf: number|null, proofFile: string|null, totalCostUsd: number, runs: object[],
 *   notFound: Array<string|number|boolean>, sonarFindings: object[], lintFindings: object[], crashErrors: string[],
 *   tz: string|null, pr: object|null, gate: object|null, summary: string }>}  summary: '<verdict or retry> <reason>' (clipped).
 * @example // open_pr { ready: false, outcome: 'lint_failed', lintFindings: [{ rule: 'no-unused-vars', line: 4, message: '...' }] }
 *   // → { attempt: 1, retry: true, reason: 'weak_test:fork_lint', lintFindings: [{ rule: 'no-unused-vars', line: 4, ... }], ... }
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt; the Examiner output or the Sceptic
 *   output of this attempt ('exam is missing ...' / 'sceptic is missing for a test that passed check_test') is missing,
 *   or is from another attempt, for a test that passed check_test (a wiring bug; a missing review never counts as no
 *   veto); decideVerdict's own TypeErrors.
 * @example await judgeStep({ issue: 929, rep, check, exam, sceptic, prev: null }, deps)
 *   // → { attempt: 1, retry: false, final: true, verdict: 'still_broken', reason: 'fails_today', ... }
 * @example // Sceptic { outcome: 'failed', veto: false, reason: 'sceptic_failed:tirion' } on attempt 1
 *   // → { attempt: 1, retry: false, final: true, verdict: 'could_not_reproduce', reason: 'sceptic_failed', ... }
 * @example // weak test on attempt 1 → { attempt: 1, retry: true, final: false, verdict: null, reason: 'weak_test:no_expected_from_issue', ... }
 * @example // #1137: check { ok: false, reasons: ['expected_not_in_issue', 'no_expected_from_issue'], checked: [{ method: 'equal', value: '37 months', found: false }] }
 *   // → { attempt: 1, retry: true, reason: 'weak_test:expected_not_in_issue,no_expected_from_issue', notFound: ['37 months'], ... }
 * @example // #1234: check { ok: false, reasons: ['crashed_latest:error', 'no_expected_from_issue'], latest: { outcome: 'crashed', failures: [{ name: 't', kind: 'error', message: 'x.toObject is not a function' }], ... } }
 *   // → { attempt: 1, retry: true, reason: 'weak_test:crashed_latest:error,no_expected_from_issue', crashErrors: ['x.toObject is not a function'], ... }
 * @example // veto on attempt 2 → { attempt: 2, retry: false, final: true, verdict: 'could_not_reproduce', reason: 'sceptic_veto:Expected value is made up.', ... }
 */
export async function judgeStep(args, deps) {
  const { issue, rep, prev = null } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  const check = sameAttempt(args.check, attempt);
  const exam = sameAttempt(args.exam, attempt);
  const sceptic = sameAttempt(args.sceptic, attempt);
  const pr = sameAttempt(args.pr, attempt);
  const gate = sameAttempt(args.gate, attempt);
  const earlier = sameAttempt(prev, attempt - 1);
  let cause = null;
  if (rep.outcome !== 'written') cause = `no_proof:${rep.reason ?? 'unknown'}`;
  else if (!check?.ok) cause = `weak_test:${(check?.reasons ?? ['not_checked']).join(',')}`;
  else if (pr?.outcome === 'lint_failed') cause = 'weak_test:fork_lint';
  else if (!pr?.ready) cause = `pr_failed:${pr?.reason ?? 'missing'}`;
  else if (gate?.ok !== true && gate?.outcome === 'timeout') cause = 'sonar_timeout';
  else if (!gate?.ok) cause = `sonar_rejected:${gate?.reason ?? 'missing'}`;
  if (cause === null && !exam) throw new TypeError('exam is missing for a test that passed check_test');
  if (cause === null && !sceptic) throw new TypeError('sceptic is missing for a test that passed check_test');
  const useRuns = cause === null;
  const unreviewed = useRuns && SCEPTIC_FAILURES.has(sceptic.outcome);
  if (unreviewed) cause = 'sceptic_failed';
  const settled = useRuns && !unreviewed;
  const decided = deps.tools.decideVerdict({
    reported: settled ? exam.reported : null, latest: settled ? exam.latest : null,
    fixVersion: settled ? exam.fixVersion : null, duplicateOf: settled ? exam.duplicateOf : null,
    vetoed: settled && sceptic.veto === true, attempt: unreviewed ? MAX_ATTEMPTS : attempt, maxAttempts: MAX_ATTEMPTS,
  });
  let reason = cause ?? decided.reason;
  if (cause === null && decided.reason === 'sceptic_veto') reason = `sceptic_veto:${sceptic.reason}`;
  const retry = !decided.final;

  const repro = useRuns ? [exam.reported, exam.latest] : [check?.latest];
  const runs = [
    ...(Array.isArray(earlier?.runs) ? earlier.runs : []),
    {
      kind: 'attempt', attempt, proof: rep.outcome, reason, retry,
      sceptic: sceptic ? {
        skipped: sceptic.skipped, mistakenReport: sceptic.mistakenReport === true, veto: sceptic.veto, reason: sceptic.reason,
      } : null,
    },
    ...(gate ? [{ kind: 'gate', attempt, outcome: gate.outcome, reason: gate.reason, rules: Array.isArray(gate.rules) ? gate.rules : [] }] : []),
    ...repro.filter(isPlainObject),
    ...(useRuns && Array.isArray(exam.zoneRuns) ? exam.zoneRuns.filter(isPlainObject) : []),
    ...(useRuns && exam.fixSearch ? [{ kind: 'fix_search', attempt, ...exam.fixSearch }] : []),
  ];
  const totalCostUsd = (typeof earlier?.totalCostUsd === 'number' ? earlier.totalCostUsd : 0)
    + costOf(rep) + costOf(sceptic);
  const verdict = decided.final ? decided.verdict : null;
  return {
    attempt, retry, final: decided.final, verdict, reason, notFound: notFoundOf(check),
    fixVersion: useRuns && decided.final ? exam.fixVersion : null,
    duplicateOf: useRuns && decided.final ? exam.duplicateOf : null,
    proofFile: rep.outcome === 'written' ? rep.proofFile : null,
    sonarFindings: cause?.startsWith('sonar_rejected:') && Array.isArray(gate?.findings) ? gate.findings : [],
    lintFindings: cause === 'weak_test:fork_lint' && Array.isArray(pr?.lintFindings) ? pr.lintFindings : [],
    crashErrors: crashErrorsOf(check, exam),
    tz: useRuns && typeof exam.tz === 'string' ? exam.tz : null,
    pr: pr?.ready && isPositiveInt(pr.number) ? { number: pr.number, url: pr.url, headSha: pr.headSha, outcome: pr.outcome } : null,
    gate: gate ? { outcome: gate.outcome, reason: gate.reason, rules: Array.isArray(gate.rules) ? gate.rules : [], issueCount: gate.issueCount ?? 0 } : null,
    totalCostUsd, runs, summary: `${verdict ?? 'retry'} ${clip(reason)}`,
  };
}

/**
 * Where the Clerk saves one night's proof of one issue: under runs/, the code-written evidence folder (ESLint and
 * SonarQube already skip it), one folder per night, so a night never overwrites the committed proofs/ or another
 * night's proofs. Pure.
 * @param {string} root  Absolute project root.
 * @param {string} nightId  As log.js's isNightId.
 * @param {number} issue  Positive integer.
 * @returns {{ file: string, relative: string }}  file: `<root>/runs/proofs/<nightId>/<issue>.test.cjs` (absolute);
 *   relative: 'runs/proofs/<nightId>/<issue>.test.cjs' ('/'-separated, the ledger's proofFile, which `npm run prove`
 *   and the Fixer resolve against root).
 * @throws {TypeError} root not absolute ('root must be an absolute path'), an invalid nightId ('invalid nightId:
 *   <value>'), or issue not a positive integer.
 * @example nightProofPath('C:\\repo', 'night-2026-12-21', 929)
 *   // → { file: 'C:\\repo\\runs\\proofs\\night-2026-12-21\\929.test.cjs', relative: 'runs/proofs/night-2026-12-21/929.test.cjs' }
 */
export function nightProofPath(root, nightId, issue) {
  if (!isAbsolute(root)) throw new TypeError('root must be an absolute path');
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  checkIssueArg(issue);
  return {
    file: path.join(root, 'runs', 'proofs', nightId, `${issue}.test.cjs`),
    relative: `runs/proofs/${nightId}/${issue}.test.cjs`,
  };
}

/**
 * Clerk (code): saves the proof and writes the ledger record, keyed by issue (rerunning it rewrites the same record).
 *   - scout not 'ready' → record { issue, title (or ''), verdict: null, reason: 'not_checked:<scout reason>', tz,
 *     versions: { reported, latest, fix: null }, runs: [], costUsd: 0 }; outcome 'not_checked'.
 *   - otherwise judge must be final: the proof (judge.proofFile, when set) is copied to nightProofPath(root, nightId,
 *     issue).file, i.e. `<root>/runs/proofs/<nightId>/<issue>.test.cjs` (folder created; through a temp file and a
 *     rename, so a crash never leaves a partial proof), and the record is { issue, title, verdict, reason, proofFile:
 *     'runs/proofs/<nightId>/<issue>.test.cjs' (nightProofPath's relative, '/'-separated) or null, tz,
 *     versions: { reported, latest, fix: judge.fixVersion }, runs: judge.runs, plus for 'already_fixed' { kind: 'level',
 *     level: 'version', note: VERSION_LEVEL_NOTE }, commit: null, failingLine: null, duplicateOf: judge.duplicateOf,
 *     costUsd: judge.totalCostUsd, gate }; outcome 'recorded'. tz is judge.tz (the Examiner's zone) when set, else
 *     scout.tz. gate: with config.gate { mode: 'sonar', testPr: judge.pr, sonar: judge.gate, merge: publish.merge ??
 *     null, coverage: publish.coverage ?? null, publish: publish.outcome ?? null }; without it { mode: 'skipped' }.
 *   Both records also carry nightId = config.nightId (the night that wrote them; the report scores only its own night) and
 *   recheckOf = scout.lesson.nightId (the earlier night this one rechecked; null without a lesson).
 *   tools.writeRecord({ dir: ledgerDir, record, now }).
 * @param {{ issue: number, scout: object, judge: object|null, publish?: object|null }} args
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ outcome: 'recorded'|'not_checked', issue: number, verdict: string|null, reason: string,
 *   proofFile: string|null, totalCostUsd: number, summary: string }>}  summary: 'recorded <verdict> <reason>' or
 *   'not_checked <reason>' (clipped).
 * @throws {TypeError} issue not a positive integer; scout missing; scout 'ready' but judge missing or not final;
 *   writeRecord's TypeErrors.
 * @example await clerkStep({ issue: 929, scout, judge }, deps)
 *   // with nightId 'night-2026-12-21': writes runs/ledger/night-2026-12-21/929.json and runs/proofs/night-2026-12-21/929.test.cjs;
 *   // <root>/proofs/ is never written
 *   // → { outcome: 'recorded', issue: 929, verdict: 'already_fixed', reason: 'fixed_by_version', proofFile: 'runs/proofs/night-2026-12-21/929.test.cjs', totalCostUsd: 0.31, summary: 'recorded already_fixed fixed_by_version' }
 * @example await clerkStep({ issue: 1, scout: { outcome: 'not_checked', reason: 'dropped:feature_request', ... }, judge: null }, deps)
 *   // → { outcome: 'not_checked', verdict: null, reason: 'not_checked:dropped:feature_request', proofFile: null, totalCostUsd: 0, ... }
 */
export async function clerkStep(args, deps) {
  const { issue, scout, judge = null, publish = null } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(scout)) throw new TypeError('scout must be a scout output');
  const { config, tools, now } = deps;
  const versions = { reported: scout.reportedVersion ?? null, latest: scout.latestVersion ?? null, fix: null };
  const title = scout.issue?.title ?? '';
  const recheckOf = scout.lesson?.nightId ?? null;
  if (scout.outcome !== 'ready') {
    const reason = `not_checked:${scout.reason}`;
    await tools.writeRecord({
      dir: config.ledgerDir, now,
      record: toPlainJson({
        issue, title, verdict: null, reason, tz: scout.tz ?? null, versions, runs: [], costUsd: 0, nightId: config.nightId, recheckOf,
      }),
    });
    return { outcome: 'not_checked', issue, verdict: null, reason, proofFile: null, totalCostUsd: 0, summary: `not_checked ${clip(reason)}` };
  }
  if (!isPlainObject(judge) || judge.final !== true) throw new TypeError('judge must be a final judge output');
  let proofFile = null;
  if (judge.proofFile) {
    const target = nightProofPath(config.root, config.nightId, issue);
    await mkdir(path.dirname(target.file), { recursive: true });
    const temp = `${target.file}.${process.pid}.tmp`;
    try {
      await copyFile(judge.proofFile, temp);
      await renameWithRetry(temp, target.file);
    } finally {
      await rm(temp, { force: true });
    }
    proofFile = target.relative;
  }
  const totalCostUsd = typeof judge.totalCostUsd === 'number' ? judge.totalCostUsd : 0;
  await tools.writeRecord({
    dir: config.ledgerDir, now,
    record: toPlainJson({
      issue, title, verdict: judge.verdict, reason: judge.reason, proofFile, tz: judge.tz ?? scout.tz,
      versions: { ...versions, fix: judge.fixVersion ?? null },
      runs: [...(judge.runs ?? []), ...(judge.verdict === 'already_fixed' ? [{ kind: 'level', level: 'version', note: VERSION_LEVEL_NOTE }] : [])],
      commit: null, failingLine: null, duplicateOf: judge.duplicateOf ?? null, costUsd: totalCostUsd,
      gate: config.gate ? {
        mode: 'sonar', testPr: judge.pr ?? null, sonar: judge.gate ?? null, merge: publish?.merge ?? null,
        coverage: publish?.coverage ?? null, publish: publish?.outcome ?? null,
      } : { mode: 'skipped' },
      nightId: config.nightId, recheckOf,
    }),
  });
  return {
    outcome: 'recorded', issue, verdict: judge.verdict, reason: judge.reason, proofFile, totalCostUsd,
    summary: `recorded ${judge.verdict} ${clip(judge.reason)}`,
  };
}
