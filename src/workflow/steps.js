import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildReproducerPrompt, parseReproducerResult } from '../agents/reproducer.js';
import { SCEPTIC_SCHEMA, buildScepticPrompt, parseScepticResult } from '../agents/sceptic.js';
import { projectDirs } from '../cli/common.js';
import { checkProofSource, checkTest } from '../tools/check_test.js';
import { fetchIssue } from '../tools/fetch_issues.js';
import { PROBE_OUTCOMES, findFixVersion } from '../tools/find_fix_version.js';
import { groupDuplicates } from '../tools/group_duplicates.js';
import { installVersion, npmVersions } from '../tools/install_version.js';
import { listRecords, writeRecord } from '../tools/ledger.js';
import { pickCandidates } from '../tools/pick_candidates.js';
import { runRepro } from '../tools/run_repro.js';
import { isNightId } from '../tools/log.js';
import { runTirion } from '../tools/run_tirion.js';
import { decideVerdict } from '../tools/verdict.js';
import { compareVersions } from '../tools/versions.js';
import { DEFAULT_WORK_ROOT, PROJECT_ROOT, prepareWorktree, resetWorktree } from '../tools/worktree.js';

/** Attempts per issue: the first Reproducer try and one retry (the judge → reproducer loop's maxPasses). */
export const MAX_ATTEMPTS = 2;

/**
 * The default fork clone, the dayjs fork the Reproducer works in: a folder named `dayjs-nightshift` next to this repo,
 * i.e. path.resolve(PROJECT_ROOT, '..', 'dayjs-nightshift') (worktree.js's PROJECT_ROOT), absolute on every platform.
 * FORK_DIR overrides it (see .env.example). No machine- or user-specific path is built in.
 * @example DEFAULT_FORK_DIR // with the repo at /home/ci/still-broken → '/home/ci/dayjs-nightshift'
 */
export const DEFAULT_FORK_DIR = path.resolve(PROJECT_ROOT, '..', 'dayjs-nightshift');

/** The step ids, in flow order. Each is one toolStep of the issue workflow and one role. */
export const STEP_IDS = Object.freeze(['scout', 'reproducer', 'check_test', 'examiner', 'sceptic', 'judge', 'clerk']);

/** Shown in records: verdicts are found by npm version only, because bisect_commit is not built yet. */
export const VERSION_LEVEL_NOTE = 'version level: commit bisect not built, so no fixing commit is named';

/** The real modules every step uses; deps.tools replaces any of them (tests pass fakes). */
export const REAL_STEP_TOOLS = Object.freeze({
  fetchIssue, npmVersions, pickCandidates, prepareWorktree, resetWorktree, buildReproducerPrompt, runTirion,
  parseReproducerResult, checkProofSource, checkTest, installVersion, runRepro, findFixVersion, groupDuplicates,
  listRecords, buildScepticPrompt, parseScepticResult, decideVerdict, writeRecord,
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
 * @param {string} config.root          Absolute project root: ledger `<root>/runs/ledger`, cache `<root>/.cache`,
 *   saved proofs `<root>/proofs`.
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
 * @param {string} [config.token]       GitHub token, passed to fetchIssue only.
 * @param {typeof fetch} [config.fetch=globalThis.fetch]
 * @returns {object} A new object with every field above set (token stays undefined when not given), plus
 *   ledgerDir, cacheDir and proofsDir (absolute, from root).
 * @throws {TypeError} when config is not an object; root, forkDir, workRoot or tirionExe is not an absolute path;
 *   nightId is missing or invalid ('invalid nightId: <value>'); a model or providerProfile is not a non-empty string; the two models are equal ('reproducerModel and
 *   scepticModel must differ'); costCapUsd is not a positive finite number; a timeout or max-requests value is not a
 *   positive integer; tz is not a non-empty string; fetch is not a function.
 * @example checkStepConfig({ root: 'C:\\repo', tirionExe: 'C:\\t\\tirion.exe', nightId: 'night-2026-12-21', reproducerModel: 'claude-opus-5-5', scepticModel: 'claude-sonnet-5-5', costCapUsd: 1 })
 *   // → { root: 'C:\\repo', forkDir: DEFAULT_FORK_DIR, workRoot: DEFAULT_WORK_ROOT, providerProfile: 'claude-plan',
 *   //     reproducerTimeoutSec: 900, scepticTimeoutSec: 300, ..., ledgerDir: 'C:\\repo\\runs\\ledger', ... }
 * @example checkStepConfig({ ..., reproducerModel: 'm', scepticModel: 'm' })  // throws TypeError('reproducerModel and scepticModel must differ')
 */
export function checkStepConfig(config) {
  if (!isPlainObject(config)) throw new TypeError('config must be an object');
  const out = {
    forkDir: DEFAULT_FORK_DIR, workRoot: DEFAULT_WORK_ROOT, providerProfile: 'claude-plan',
    reproducerTimeoutSec: 900, scepticTimeoutSec: 300, reproducerMaxRequests: 40, scepticMaxRequests: 8,
    tz: 'UTC', fetch: globalThis.fetch,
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
  const { ledgerDir, cacheDir, proofsDir } = projectDirs(out.root);
  return { ...out, ledgerDir, cacheDir, proofsDir };
}

/**
 * Builds the dependencies every step reads, from a config and optional replacements. Throws as checkStepConfig.
 * @param {object} deps
 * @param {object} deps.config  See checkStepConfig.
 * @param {Partial<typeof REAL_STEP_TOOLS>} [deps.tools]  Replacements for the real modules (missing ones stay real).
 * @param {() => number} [deps.now=Date.now]
 * @param {(file: string, args: string[], options: object) => Promise<object>} [deps.run]  Process runner passed to
 *   prepareWorktree and resetWorktree (their `run`); default: theirs.
 * @returns {{ config: object, tools: object, now: () => number, run: Function|undefined }}
 * @throws {TypeError} as checkStepConfig; when tools is not an object or a tool is not a function; now is not a function.
 * @example const deps = createStepDeps({ config, tools: { runTirion: fakeRunTirion } })
 */
export function createStepDeps(deps) {
  const { config, tools = {}, now = Date.now, run } = deps ?? {};
  if (!isPlainObject(tools)) throw new TypeError('tools must be an object');
  const merged = { ...REAL_STEP_TOOLS, ...tools };
  for (const [name, fn] of Object.entries(merged)) {
    if (typeof fn !== 'function') throw new TypeError(`tools.${name} must be a function`);
  }
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  if (run !== undefined && typeof run !== 'function') throw new TypeError('run must be a function');
  return { config: checkStepConfig(config), tools: merged, now, run };
}

/** A small, plain JSON view of a runRepro result (what checkpoints and the ledger keep). */
function runSummary(run, version, attempt) {
  return {
    kind: 'repro', attempt, version, outcome: run.outcome, reason: run.reason, tz: run.tz,
    tzOffsetMinutes: run.tzOffsetMinutes, tests: run.tests, failures: run.failures,
  };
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
    await rename(temp, file);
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

function clip(text, max = 300) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

const costOf = (result) => (typeof result?.costUsd === 'number' && Number.isFinite(result.costUsd) && result.costUsd >= 0 ? result.costUsd : 0);

/**
 * Scout (code): reads the issue (cached), the published dayjs versions, and the version the issue reports.
 * A dropped or unreadable issue is a value (outcome 'not_checked'), which the workflow sends straight to the Clerk.
 *
 * @param {{ issue: number }} args  issue: positive integer (the workflow input's issue).
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ outcome: 'ready'|'not_checked', issue: { number: number, title: string, body: string }|null,
 *   reportedVersion: string|null, versionSource: 'issue_text'|'release_at_creation'|null, latestVersion: string|null,
 *   tz: string, reason: string|null, summary: string }>}  Plain JSON. tz = deps.config.tz (default 'UTC').
 *   1. tools.fetchIssue({ number, token, fetch, cacheDir, now }) gives no issue (outcome 'not_found', or
 *      'rate_limited' with no cache) → 'not_checked', reason 'issue_unavailable:<its outcome>', issue null, versions null.
 *   2. tools.npmVersions({ fetch, cacheDir, now }); latestVersion = its latest.
 *   3. tools.pickCandidates({ issues: [issue], npm }) drops it → 'not_checked', reason 'dropped:<its reason>' (or
 *      'dropped:not_picked' when neither list holds it), reportedVersion null.
 *   4. Otherwise 'ready' with the candidate's reportedVersion and versionSource, reason null.
 *   summary: 'ready <reported> (<source>), latest <latest>' or 'not_checked <reason>'.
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
  const notChecked = (reason, found, latestVersion) => ({
    outcome: 'not_checked', issue: found, reportedVersion: null, versionSource: null, latestVersion, tz, reason,
    summary: `not_checked ${reason}`,
  });
  const fetched = await tools.fetchIssue({ number: issue, token: config.token, fetch: config.fetch, cacheDir: config.cacheDir, now });
  if (!isPlainObject(fetched?.issue)) return notChecked(`issue_unavailable:${fetched?.outcome ?? 'unknown'}`, null, null);
  const found = { number: issue, title: String(fetched.issue.title ?? ''), body: String(fetched.issue.body ?? '') };
  const npm = await tools.npmVersions({ fetch: config.fetch, cacheDir: config.cacheDir, now });
  const latestVersion = npm.latest;
  const picked = tools.pickCandidates({ issues: [fetched.issue], npm });
  const candidate = picked.candidates.find((c) => c.number === issue);
  if (!candidate) {
    const drop = picked.dropped.find((d) => d.number === issue);
    return notChecked(`dropped:${drop?.reason ?? 'not_picked'}`, found, latestVersion);
  }
  return {
    outcome: 'ready', issue: found, reportedVersion: candidate.reportedVersion, versionSource: candidate.versionSource,
    latestVersion, tz, reason: null,
    summary: `ready ${candidate.reportedVersion} (${candidate.versionSource}), latest ${latestVersion}`,
  };
}

/**
 * Reproducer (Tirion): prepares the issue's worktree and asks Tirion to write `proof.test.cjs` there. A Tirion
 * timeout or failure is a value (outcome 'no_proof'); the workflow sends it to the judge as unsettled.
 *
 * Attempt = judge.attempt + 1 when the judge sent the issue back (judge.retry true), else 1. Steps:
 *   1. tools.prepareWorktree({ forkDir, workRoot, issue, run? }); 'failed' → 'no_proof', reason
 *      'worktree_failed:<its step>' (Tirion is not called).
 *   2. When it was 'reused' (attempt 2, or a rerun after a crash), tools.resetWorktree({ dir, run? }) first; not
 *      'clean' → 'no_proof', reason 'worktree_dirty:<its reason>'.
 *   3. tools.buildReproducerPrompt({ issue: scout.issue, reportedVersion, latestVersion, retryReason, tz,
 *      notFoundValues }), where retryReason = judge.reason on attempt 2, else null, and notFoundValues =
 *      judge.notFound on attempt 2 when it is an array, else [].
 *   4. tools.runTirion({ role: 'reproducer', issue, nightId, cwd: dir, prompt, model: reproducerModel, providerProfile,
 *      timeoutSec: reproducerTimeoutSec, maxRequests: reproducerMaxRequests, costCapUsd, tirionExe, signal }).
 *   5. tools.parseReproducerResult({ result, cwd: dir }). 'written' → the proof is copied to
 *      `<cacheDir>/proofs/issue-<n>-attempt-<a>.test.cjs` (so a worktree reset can't lose it) and outcome 'written';
 *      anything else → 'no_proof' with its reason.
 * @param {{ issue: number, scout: object, judge: object|null }} args  scout: scoutStep's output with outcome 'ready';
 *   judge: the previous pass's judgeStep output, or null on the first pass.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @param {{ signal?: AbortSignal }} [ctx]  Omega's tool context; its signal (step timeout) is passed to runTirion.
 * @returns {Promise<{ outcome: 'written'|'no_proof', attempt: number, retryReason: string|null, proofFile: string|null,
 *   proofSha256: string|null, tirionOutcome: string|null, reason: string|null, costUsd: number,
 *   modelRequests: number|null, summary: string }>}
 *   costUsd: the Tirion turn's cost (0 when Tirion was not called or reported none). proofFile: the absolute cached
 *   copy, null unless 'written'. tirionOutcome: parseReproducerResult's outcome, null when Tirion was not called.
 *   summary: 'written attempt <a>' or 'no_proof attempt <a>: <reason>'.
 * @throws {TypeError} issue not a positive integer; scout not 'ready'; judge given but not asking for a retry, or the
 *   attempt would pass MAX_ATTEMPTS (a wiring bug). runTirion / prepareWorktree misconfiguration errors pass through.
 * @example await reproducerStep({ issue: 929, scout, judge: null }, deps, { signal })
 *   // → { outcome: 'written', attempt: 1, retryReason: null, proofFile: '<root>\\.cache\\proofs\\issue-929-attempt-1.test.cjs', costUsd: 0.21, ... }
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
    ...base, ...extra, outcome: 'no_proof', reason, summary: `no_proof attempt ${attempt}: ${clip(reason)}`,
  });

  const prepared = await tools.prepareWorktree({ forkDir: config.forkDir, workRoot: config.workRoot, issue, ...runOpt });
  if (prepared.outcome === 'failed') return noProof(`worktree_failed:${prepared.step}`);
  if (prepared.outcome === 'reused') {
    const reset = await tools.resetWorktree({ dir: prepared.dir, ...runOpt });
    if (reset.outcome !== 'clean') return noProof(`worktree_dirty:${reset.reason}`);
  }
  const notFoundValues = Array.isArray(judge?.notFound) ? judge.notFound : [];
  const prompt = tools.buildReproducerPrompt({
    issue: scout.issue, reportedVersion: scout.reportedVersion, latestVersion: scout.latestVersion, retryReason, tz: scout.tz,
    notFoundValues,
  });
  const result = await tools.runTirion({
    role: 'reproducer', issue, nightId: config.nightId, cwd: prepared.dir, prompt, model: config.reproducerModel,
    providerProfile: config.providerProfile, timeoutSec: config.reproducerTimeoutSec,
    maxRequests: config.reproducerMaxRequests, costCapUsd: config.costCapUsd, tirionExe: config.tirionExe,
    signal: ctx?.signal,
  });
  const spent = { costUsd: costOf(result), modelRequests: Number.isInteger(result?.modelRequests) ? result.modelRequests : null };
  const parsed = tools.parseReproducerResult({ result, cwd: prepared.dir });
  if (parsed.outcome !== 'written') return noProof(parsed.reason ?? parsed.outcome, { ...spent, tirionOutcome: parsed.outcome });

  const proofFile = path.join(config.cacheDir, 'proofs', `issue-${issue}-attempt-${attempt}.test.cjs`);
  await mkdir(path.dirname(proofFile), { recursive: true });
  await copyFile(parsed.proofPath, proofFile);
  const proofSha256 = sha256(await readFile(proofFile, 'utf8'));
  return {
    ...base, ...spent, outcome: 'written', proofFile, proofSha256, tirionOutcome: 'written', reason: null,
    summary: `written attempt ${attempt}`,
  };
}

/**
 * check_test (code): the weak-test gate, run before the Examiner so a weak test never reaches the Sceptic.
 *   1. tools.checkProofSource(<proof text>) not ok → ok false, reasons 'unsafe_proof:<code>' each, latest null; the proof
 *      is NOT run.
 *   2. tools.installVersion({ version: latestVersion, cacheDir }); not 'installed'/'cached' → throws (an install
 *      problem is not the test's fault; the step's retry runs it again).
 *   3. tools.runRepro({ testFile: proofFile, versionDir, expectedVersion: latestVersion, tz }) on today's version.
 *   4. tools.checkTest({ issueText: title + '\n' + body, assertions: <that run's assertions> }).
 *   ok = the run did not crash and checkTest is ok. reasons = ['crashed_latest:<run reason>'] when it crashed, then
 *   checkTest's reasons.
 * @param {{ issue: number, scout: object, rep: object }} args  rep: reproducerStep's output with outcome 'written'.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ ok: boolean, attempt: number, reasons: string[], latest: object|null,
 *   checked: Array<{ method: string, value: string|number, found: boolean }>, summary: string }>}
 *   latest: the run on latestVersion as { kind: 'repro', attempt, version, outcome, reason, tz, tzOffsetMinutes, tests,
 *   failures } (the Examiner reuses it). summary: 'ok latest <outcome>' or 'weak <reasons joined by ,>'.
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt or not 'written'.
 * @throws {Error} the latest version could not be installed ('install_failed:<version>:<reason>').
 * @example await checkTestStep({ issue: 929, scout, rep }, deps)
 *   // → { ok: true, attempt: 1, reasons: [], latest: { kind: 'repro', version: '1.11.13', outcome: 'failed_assertion', ... }, checked: [...], summary: 'ok latest failed_assertion' }
 * @example // expected value made up → { ok: false, reasons: ['expected_not_in_issue'], summary: 'weak expected_not_in_issue', ... }
 * @example // proof requires 'fs' → { ok: false, reasons: ['unsafe_proof:require_not_allowed'], latest: null, checked: [], ... }
 */
export async function checkTestStep(args, deps) {
  const { issue, scout, rep } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  if (rep.outcome !== 'written' || !isAbsolute(rep.proofFile)) throw new TypeError('rep must be a written reproducer output');
  const { config, tools } = deps;
  const weak = (reasons, latest = null, checked = []) => ({
    ok: false, attempt, reasons, latest, checked, summary: `weak ${reasons.join(',')}`,
  });
  const source = await readFile(rep.proofFile, 'utf8');
  const screen = tools.checkProofSource(source);
  if (!screen.ok) return weak(screen.reasons.map((r) => `unsafe_proof:${r}`));

  const version = scout.latestVersion;
  const installed = await tools.installVersion({ version, cacheDir: config.cacheDir });
  if (installed.outcome !== 'installed' && installed.outcome !== 'cached') {
    throw new Error(`install_failed:${version}:${installed.reason}`);
  }
  const run = await tools.runRepro({ testFile: rep.proofFile, versionDir: installed.dir, expectedVersion: version, tz: scout.tz });
  const latest = runSummary(run, version, attempt);
  const check = tools.checkTest({ issueText: `${scout.issue.title}\n${scout.issue.body}`, assertions: run.assertions ?? [] });
  const reasons = [...(run.outcome === 'crashed' ? [`crashed_latest:${run.reason}`] : []), ...check.reasons];
  if (reasons.length > 0) return weak(reasons, latest, check.checked);
  return { ok: true, attempt, reasons: [], latest, checked: check.checked, summary: `ok latest ${run.outcome}` };
}

/** Saved fix-search probes for one proof: `<cacheDir>/probes/issue-<n>-<first 12 hex of the proof's sha256>.json`. */
export function probeFilePath(cacheDir, issue, proofSha256) {
  return path.join(cacheDir, 'probes', `issue-${issue}-${String(proofSha256).slice(0, 12)}.json`);
}

async function loadSavedProbes(file) {
  const data = await readJsonOr(file, {});
  const saved = isPlainObject(data?.saved) ? data.saved : {};
  return Object.fromEntries(Object.entries(saved).filter(([, outcome]) => PROBE_OUTCOMES.includes(outcome)));
}

/**
 * Examiner (code): runs the proof on the reported version (today's run comes from check_test), searches for the first
 * fixed version, and checks the ledger for a duplicate. Verdicts stay at version level: bisect_commit is not built,
 * so commit and failingLine are always null for now.
 *   1. reported === latest → the reported run is check_test's latest run. Otherwise tools.installVersion(reported);
 *      not 'installed'/'cached' → reported run null and a note 'install_failed:<version>:<outcome>' (the judge then
 *      gets 'reported_not_run'); else tools.runRepro on it.
 *   2. Only when the reported run is failed_assertion, the latest passed and reported < latest: tools.findFixVersion
 *      over tools.npmVersions().versions with a probe that installs a version (not installed → 'install_failed') and
 *      runs the proof (its outcome). Probes are saved after each one to probeFilePath(cacheDir, issue, proofSha256),
 *      as { issue, proofSha256, saved: { <version>: <outcome> } }, and passed back as `saved`, so a rerun of the step
 *      after a crash repeats no probe. A saved file for another proof is never read (the name holds the proof's hash).
 *   3. tools.groupDuplicates over tools.listRecords({ dir: ledgerDir }) without this issue, plus
 *      { issue, commit: null, failingLine: null }; duplicateOf = its duplicateOf[issue] or null.
 * @param {{ issue: number, scout: object, rep: object, check: object }} args  check: checkTestStep's output for the
 *   same attempt, with ok true.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ attempt: number, reported: object|null, latest: object, fixVersion: string|null,
 *   fixSearch: null|{ outcome: 'found'|'not_monotonic'|'crashed'|'install_failed', lastBad: string, firstGood: string,
 *     probes: Array<{ version: string, outcome: string, saved: boolean }> }, duplicateOf: number|null, commit: null,
 *   failingLine: null, level: 'version', notes: string[], summary: string }>}
 *   reported / latest: run summaries as in check_test. summary: 'reported <outcome|not_run>, latest <outcome>' plus
 *   ', fix <version>' and ', duplicate of #<n>' when found.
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
  const { reportedVersion, latestVersion, tz } = scout;
  const latest = check.latest;
  const notes = [];

  const runOn = async (version) => {
    const installed = await tools.installVersion({ version, cacheDir: config.cacheDir });
    if (installed.outcome !== 'installed' && installed.outcome !== 'cached') return { installed, run: null };
    return { installed, run: await tools.runRepro({ testFile: rep.proofFile, versionDir: installed.dir, expectedVersion: version, tz }) };
  };

  let reported = null;
  if (reportedVersion === latestVersion) {
    reported = { ...latest };
  } else {
    const { installed, run } = await runOn(reportedVersion);
    if (run) reported = runSummary(run, reportedVersion, attempt);
    else notes.push(`install_failed:${reportedVersion}:${installed.outcome}`);
  }

  let fixVersion = null;
  let fixSearch = null;
  if (reported?.outcome === 'failed_assertion' && latest.outcome === 'passed'
    && compareVersions(reportedVersion, latestVersion) < 0) {
    const file = probeFilePath(config.cacheDir, issue, rep.proofSha256);
    let saved = await loadSavedProbes(file);
    const npm = await tools.npmVersions({ fetch: config.fetch, cacheDir: config.cacheDir, now });
    const probe = async (version) => {
      const { run } = await runOn(version);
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

  const others = (await tools.listRecords({ dir: config.ledgerDir })).filter((r) => r.issue !== issue);
  const grouped = tools.groupDuplicates([...others, { issue, commit: null, failingLine: null }]);
  const duplicateOf = grouped.duplicateOf[issue] ?? null;

  const summary = [
    `reported ${reported?.outcome ?? 'not_run'}`, `latest ${latest.outcome}`,
    ...(fixVersion ? [`fix ${fixVersion}`] : []), ...(duplicateOf ? [`duplicate of #${duplicateOf}`] : []),
  ].join(', ');
  return {
    attempt, reported, latest, fixVersion, fixSearch, duplicateOf, commit: null, failingLine: null, level: 'version',
    notes, summary,
  };
}

/**
 * Sceptic (Tirion, another model, read-only): sees ONLY the issue and the proof source, and can veto the proof.
 * It is skipped (no Tirion call) when its answer can't change the outcome: when
 * tools.decideVerdict({ reported, latest, fixVersion, duplicateOf, vetoed: false, attempt: 1, maxAttempts: 2 }) on the
 * Examiner's results is not final (unsettled either way) or is 'duplicate' (the duplicate rule comes before the veto).
 * Otherwise tools.runTirion({ role: 'sceptic', issue, nightId, cwd: <workRoot>/issue-<n>-sceptic (an empty folder, created),
 * prompt: tools.buildScepticPrompt({ issue: scout.issue, testSource, tz: scout.tz }), schema: SCEPTIC_SCHEMA, model: scepticModel,
 * providerProfile, timeoutSec: scepticTimeoutSec, maxRequests: scepticMaxRequests, costCapUsd, tirionExe, signal })
 * and tools.parseScepticResult. Fails closed: when the Sceptic gives no valid answer (timeout, failed,
 * schema_invalid), it counts as a veto with reason 'sceptic_<outcome>:<reason>'.
 * @param {{ issue: number, scout: object, rep: object, exam: object }} args  exam: examinerStep's output, same attempt.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @param {{ signal?: AbortSignal }} [ctx]
 * @returns {Promise<{ attempt: number, skipped: boolean, outcome: 'ok'|'timeout'|'failed'|'schema_invalid'|'skipped',
 *   veto: boolean, reason: string, costUsd: number, modelRequests: number|null, summary: string }>}
 *   skipped: outcome 'skipped', veto false, reason 'not_needed:<decideVerdict reason>', costUsd 0.
 *   summary: 'skipped <reason>', 'veto: <reason>' or 'no veto: <reason>' (reason clipped to 300 characters).
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt; exam missing or of another attempt.
 * @example await scepticStep({ issue: 929, scout, rep, exam }, deps, { signal })
 *   // → { attempt: 1, skipped: false, outcome: 'ok', veto: false, reason: 'Faithful to the report.', costUsd: 0.05, ... }
 * @example // latest crashed → { skipped: true, outcome: 'skipped', veto: false, reason: 'not_needed:crashed_latest', costUsd: 0, ... }
 * @example // Tirion timed out → { outcome: 'timeout', veto: true, reason: 'sceptic_timeout:exit_143', ... }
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
    return { attempt, skipped: true, outcome: 'skipped', veto: false, reason, costUsd: 0, modelRequests: null, summary: `skipped ${reason}` };
  }
  const cwd = path.join(config.workRoot, `issue-${issue}-sceptic`);
  await mkdir(cwd, { recursive: true });
  const testSource = await readFile(rep.proofFile, 'utf8');
  const result = await tools.runTirion({
    role: 'sceptic', issue, nightId: config.nightId, cwd,
    prompt: tools.buildScepticPrompt({ issue: scout.issue, testSource, tz: scout.tz }),
    schema: SCEPTIC_SCHEMA, model: config.scepticModel, providerProfile: config.providerProfile,
    timeoutSec: config.scepticTimeoutSec, maxRequests: config.scepticMaxRequests, costCapUsd: config.costCapUsd,
    tirionExe: config.tirionExe, signal: ctx?.signal,
  });
  const parsed = tools.parseScepticResult(result);
  const spent = { costUsd: costOf(result), modelRequests: Number.isInteger(result?.modelRequests) ? result.modelRequests : null };
  const veto = parsed.outcome === 'ok' ? parsed.veto : true;
  const reason = parsed.outcome === 'ok' ? parsed.reason : `sceptic_${parsed.outcome}:${parsed.reason}`;
  return {
    attempt, skipped: false, outcome: parsed.outcome, veto, reason, ...spent,
    summary: `${veto ? 'veto' : 'no veto'}: ${clip(reason)}`,
  };
}

/** The distinct expected values a weak check_test (expected_not_in_issue) could not find in the issue. */
function notFoundOf(check) {
  if (!check || check.ok || !Array.isArray(check.reasons) || !check.reasons.includes('expected_not_in_issue')) return [];
  const values = (Array.isArray(check.checked) ? check.checked : [])
    .filter((entry) => isPlainObject(entry) && entry.found === false)
    .map((entry) => entry.value)
    .filter((value) => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)));
  return [...new Set(values)];
}

/**
 * Judge (code): applies the verdict rules (tools.decideVerdict, never re-implemented here) and decides whether the
 * Reproducer tries again. Only this attempt's outputs count: a loop pass leaves the last pass's check_test, examiner
 * and sceptic outputs in the state, so each is used only when its attempt equals rep.attempt.
 *   - rep not 'written'             → cause 'no_proof:<rep.reason>', decided on no runs (unsettled);
 *   - check_test missing or not ok  → cause 'weak_test:<its reasons joined by ,>', decided on no runs (unsettled);
 *   - otherwise decideVerdict({ reported, latest, fixVersion, duplicateOf } from the Examiner, vetoed: sceptic.veto }).
 *   Always attempt = rep.attempt, maxAttempts = MAX_ATTEMPTS (2), so attempt 2 is always final.
 *   reason = the cause when there is one; 'sceptic_veto:<sceptic reason>' for a veto; else decideVerdict's reason.
 *   retry = not final. verdict = decideVerdict's verdict when final, else null.
 *   totalCostUsd = prev.totalCostUsd (when prev is attempt - 1) + rep.costUsd + this attempt's sceptic costUsd.
 *   runs = prev.runs (same rule) + this attempt's { kind: 'attempt', attempt, proof: rep.outcome, reason, retry,
 *     sceptic: { skipped, veto, reason }|null } + its repro runs (reported, latest; or check_test's latest run for a
 *     weak test) + { kind: 'fix_search', attempt, ...fixSearch } when one ran. Every entry is plain JSON.
 *   notFound = when this attempt's check_test is not ok and its reasons include 'expected_not_in_issue': the distinct
 *     `value`s of its `checked` entries with found false, in order (strings and finite numbers only); else [].
 *     reproducerStep shows them to the Reproducer on the retry.
 * @param {{ issue: number, rep: object, check: object|null, exam: object|null, sceptic: object|null, prev: object|null }} args
 *   prev: the previous pass's judge output, or null.
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ attempt: number, retry: boolean, final: boolean, verdict: string|null, reason: string,
 *   fixVersion: string|null, duplicateOf: number|null, proofFile: string|null, totalCostUsd: number, runs: object[],
 *   notFound: Array<string|number>, summary: string }>}  summary: '<verdict or retry> <reason>' (clipped).
 * @throws {TypeError} issue not a positive integer; rep without a valid attempt; the Examiner output or the Sceptic
 *   output of this attempt ('exam is missing ...' / 'sceptic is missing for a test that passed check_test') is missing,
 *   or is from another attempt, for a test that passed check_test (a wiring bug; a missing review never counts as no
 *   veto); decideVerdict's own TypeErrors.
 * @example await judgeStep({ issue: 929, rep, check, exam, sceptic, prev: null }, deps)
 *   // → { attempt: 1, retry: false, final: true, verdict: 'still_broken', reason: 'fails_today', ... }
 * @example // weak test on attempt 1 → { attempt: 1, retry: true, final: false, verdict: null, reason: 'weak_test:expected_not_in_issue', ... }
 * @example // #1137: check { ok: false, reasons: ['expected_not_in_issue'], checked: [{ method: 'equal', value: '37 months', found: false }, { method: 'equal', value: 37, found: true }] }
 *   // → { attempt: 1, retry: true, reason: 'weak_test:expected_not_in_issue', notFound: ['37 months'], ... }
 * @example // veto on attempt 2 → { attempt: 2, retry: false, final: true, verdict: 'could_not_reproduce', reason: 'sceptic_veto:Expected value is made up.', ... }
 */
export async function judgeStep(args, deps) {
  const { issue, rep, prev = null } = args ?? {};
  checkIssueArg(issue);
  const attempt = checkAttemptOf(rep, 'rep');
  const check = sameAttempt(args.check, attempt);
  const exam = sameAttempt(args.exam, attempt);
  const sceptic = sameAttempt(args.sceptic, attempt);
  const earlier = sameAttempt(prev, attempt - 1);
  let cause = null;
  if (rep.outcome !== 'written') cause = `no_proof:${rep.reason ?? 'unknown'}`;
  else if (!check?.ok) cause = `weak_test:${(check?.reasons ?? ['not_checked']).join(',')}`;
  if (cause === null && !exam) throw new TypeError('exam is missing for a test that passed check_test');
  if (cause === null && !sceptic) throw new TypeError('sceptic is missing for a test that passed check_test');
  const useRuns = cause === null;
  const decided = deps.tools.decideVerdict({
    reported: useRuns ? exam.reported : null, latest: useRuns ? exam.latest : null,
    fixVersion: useRuns ? exam.fixVersion : null, duplicateOf: useRuns ? exam.duplicateOf : null,
    vetoed: useRuns && sceptic?.veto === true, attempt, maxAttempts: MAX_ATTEMPTS,
  });
  let reason = cause ?? decided.reason;
  if (cause === null && decided.reason === 'sceptic_veto') reason = `sceptic_veto:${sceptic.reason}`;
  const retry = !decided.final;

  const repro = useRuns ? [exam.reported, exam.latest] : [check?.latest];
  const runs = [
    ...(Array.isArray(earlier?.runs) ? earlier.runs : []),
    {
      kind: 'attempt', attempt, proof: rep.outcome, reason, retry,
      sceptic: sceptic ? { skipped: sceptic.skipped, veto: sceptic.veto, reason: sceptic.reason } : null,
    },
    ...repro.filter(isPlainObject),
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
    totalCostUsd, runs, summary: `${verdict ?? 'retry'} ${clip(reason)}`,
  };
}

/**
 * Clerk (code): saves the proof and writes the ledger record, keyed by issue (rerunning it rewrites the same record).
 *   - scout not 'ready' → record { issue, title (or ''), verdict: null, reason: 'not_checked:<scout reason>', tz,
 *     versions: { reported, latest, fix: null }, runs: [], costUsd: 0 }; outcome 'not_checked'.
 *   - otherwise judge must be final: the proof (judge.proofFile, when set) is copied to `<root>/proofs/<issue>.test.cjs`
 *     and the record is { issue, title, verdict, reason, proofFile: 'proofs/<issue>.test.cjs' or null, tz,
 *     versions: { reported, latest, fix: judge.fixVersion }, runs: judge.runs + { kind: 'level', level: 'version',
 *     note: VERSION_LEVEL_NOTE }, commit: null, failingLine: null, duplicateOf: judge.duplicateOf,
 *     costUsd: judge.totalCostUsd }; outcome 'recorded'.
 *   tools.writeRecord({ dir: ledgerDir, record, now }).
 * @param {{ issue: number, scout: object, judge: object|null }} args
 * @param {ReturnType<typeof createStepDeps>} deps
 * @returns {Promise<{ outcome: 'recorded'|'not_checked', issue: number, verdict: string|null, reason: string,
 *   proofFile: string|null, totalCostUsd: number, summary: string }>}  summary: 'recorded <verdict> <reason>' or
 *   'not_checked <reason>' (clipped).
 * @throws {TypeError} issue not a positive integer; scout missing; scout 'ready' but judge missing or not final;
 *   writeRecord's TypeErrors.
 * @example await clerkStep({ issue: 929, scout, judge }, deps)
 *   // writes runs/ledger/929.json and proofs/929.test.cjs
 *   // → { outcome: 'recorded', issue: 929, verdict: 'already_fixed', reason: 'fixed_by_version', proofFile: 'proofs/929.test.cjs', totalCostUsd: 0.31, summary: 'recorded already_fixed fixed_by_version' }
 * @example await clerkStep({ issue: 1, scout: { outcome: 'not_checked', reason: 'dropped:feature_request', ... }, judge: null }, deps)
 *   // → { outcome: 'not_checked', verdict: null, reason: 'not_checked:dropped:feature_request', proofFile: null, totalCostUsd: 0, ... }
 */
export async function clerkStep(args, deps) {
  const { issue, scout, judge = null } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(scout)) throw new TypeError('scout must be a scout output');
  const { config, tools, now } = deps;
  const versions = { reported: scout.reportedVersion ?? null, latest: scout.latestVersion ?? null, fix: null };
  const title = scout.issue?.title ?? '';
  if (scout.outcome !== 'ready') {
    const reason = `not_checked:${scout.reason}`;
    await tools.writeRecord({
      dir: config.ledgerDir, now,
      record: toPlainJson({ issue, title, verdict: null, reason, tz: scout.tz ?? null, versions, runs: [], costUsd: 0 }),
    });
    return { outcome: 'not_checked', issue, verdict: null, reason, proofFile: null, totalCostUsd: 0, summary: `not_checked ${clip(reason)}` };
  }
  if (!isPlainObject(judge) || judge.final !== true) throw new TypeError('judge must be a final judge output');
  let proofFile = null;
  if (judge.proofFile) {
    await mkdir(config.proofsDir, { recursive: true });
    await copyFile(judge.proofFile, path.join(config.proofsDir, `${issue}.test.cjs`));
    proofFile = `proofs/${issue}.test.cjs`;
  }
  const totalCostUsd = typeof judge.totalCostUsd === 'number' ? judge.totalCostUsd : 0;
  await tools.writeRecord({
    dir: config.ledgerDir, now,
    record: toPlainJson({
      issue, title, verdict: judge.verdict, reason: judge.reason, proofFile, tz: scout.tz,
      versions: { ...versions, fix: judge.fixVersion ?? null },
      runs: [...(judge.runs ?? []), { kind: 'level', level: 'version', note: VERSION_LEVEL_NOTE }],
      commit: null, failingLine: null, duplicateOf: judge.duplicateOf ?? null, costUsd: totalCostUsd,
    }),
  });
  return {
    outcome: 'recorded', issue, verdict: judge.verdict, reason: judge.reason, proofFile, totalCostUsd,
    summary: `recorded ${judge.verdict} ${clip(judge.reason)}`,
  };
}
