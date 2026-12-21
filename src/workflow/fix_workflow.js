import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  SqliteWorkflowRunStore, createOmega, createWorkflowCheckpointer, defineWorkflow, inputStep, outputStep, toolStep,
  workflowEdge, workflowLoopCeiling, workflowLoopEdge,
} from '@future-agi/omega-core';
import { MAX_FIX_ADDED_LINES, buildFixerPrompt } from '../agents/fixer.js';
import { projectDirs } from '../cli/common.js';
import { auditDir } from '../cli/verify_log.js';
import { parseNightLog } from '../report/report_data.js';
import { openAuditChain, takeLock } from '../tools/audit_chain.js';
import { budgetStop } from '../tools/budget.js';
import { fetchIssue } from '../tools/fetch_issues.js';
import { lintForkTest } from '../tools/fork_lint.js';
import { forkTestPath, toForkTest } from '../tools/fork_test.js';
import { guardDiff, parseUnifiedDiff } from '../tools/guard_diff.js';
import { hooksConfigFor, refusalsFileFor } from '../tools/hook_guard.js';
import { listRecords, readRecord, writeRecord } from '../tools/ledger.js';
import { appendLog } from '../tools/log.js';
import { ciState } from '../tools/merge_pr.js';
import { buildPrBody, openPr } from '../tools/open_pr.js';
import { runTirion } from '../tools/run_tirion.js';
import { sonarGate } from '../tools/sonar_gate.js';
import { defaultRun, prepareWorktree, resetWorktree } from '../tools/worktree.js';
import { createNightLog, createStepEventHandler } from './events.js';
import { NIGHT_LOCK, costFromLog } from './night.js';
import { checkStepConfig, proofLintFindings } from './steps.js';

/** Fix attempts per issue: the first try and up to two retries (AGENTS.md: the Fixer gets up to two). */
export const MAX_FIX_ATTEMPTS = 3;

/** The workflow id Omega records every fix thread under; threads are `fix-<n>`. */
export const FIX_WORKFLOW_ID = 'nightshift-fix';

/** The step ids of the fix workflow, in flow order. */
export const FIX_STEP_IDS = Object.freeze(['fixer', 'fix_pr', 'fix_gate', 'fix_judge', 'fix_clerk']);

/** The real modules the fix steps use; deps.tools replaces any of them. */
export const REAL_FIX_TOOLS = Object.freeze({
  readRecord, writeRecord, fetchIssue, prepareWorktree, resetWorktree, runTirion, toForkTest, lintForkTest, openPr, sonarGate,
  ciState,
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const costOf = (r) => (typeof r?.costUsd === 'number' && Number.isFinite(r.costUsd) && r.costUsd >= 0 ? r.costUsd : 0);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function checkIssueArg(issue) {
  if (!isPositiveInt(issue)) throw new TypeError(`issue must be a positive integer, got ${issue}`);
}

function sameAttempt(content, attempt) {
  return isPlainObject(content) && content.attempt === attempt ? content : null;
}

/**
 * The dependencies of the fix steps. Pure apart from defaults.
 * @param {object} deps
 * @param {object} deps.config  checkStepConfig's input, gate true (the Fixer needs the fork PR and the gate), plus
 *   optional fixerModel (default reproducerModel), fixerTimeoutSec (900) and fixerMaxRequests (40), positive integers.
 * @param {Partial<typeof REAL_FIX_TOOLS>} [deps.tools]  @param {() => number} [deps.now=Date.now]
 * @param {Function} [deps.run=defaultRun]  Process runner for git.  @param {(ms: number) => Promise<void>} [deps.sleep]
 * @param {() => ({ index: number, hash: string }|null)} [deps.chainHead]
 * @returns {{ config: object, tools: object, now: Function, run: Function, sleep: Function, chainHead: Function }}
 * @throws {TypeError} as checkStepConfig; 'the Fixer needs the gate' when config.gate is not true; a bad fixer field;
 *   tools not an object ('tools must be an object'); a tool or dep that is not a function.
 */
export function createFixDeps(deps) {
  const { config, tools = {}, now = Date.now, run = defaultRun, sleep = defaultSleep, chainHead = () => null } = deps ?? {};
  if (!isPlainObject(tools)) throw new TypeError('tools must be an object');
  const checked = checkStepConfig(config);
  if (checked.gate !== true) throw new TypeError('the Fixer needs the gate');
  const fix = { fixerModel: checked.reproducerModel, fixerTimeoutSec: 900, fixerMaxRequests: 40 };
  for (const key of Object.keys(fix)) if (config[key] !== undefined) fix[key] = config[key];
  if (typeof fix.fixerModel !== 'string' || fix.fixerModel.trim() === '') throw new TypeError('fixerModel must be a non-empty string');
  if (!isPositiveInt(fix.fixerTimeoutSec) || !isPositiveInt(fix.fixerMaxRequests)) throw new TypeError('fixerTimeoutSec and fixerMaxRequests must be positive integers');
  const merged = { ...REAL_FIX_TOOLS, ...tools };
  for (const [name, fn] of Object.entries(merged)) if (typeof fn !== 'function') throw new TypeError(`tools.${name} must be a function`);
  for (const [name, fn] of [['now', now], ['run', run], ['sleep', sleep], ['chainHead', chainHead]]) {
    if (typeof fn !== 'function') throw new TypeError(`${name} must be a function`);
  }
  return { config: { ...checked, ...fix }, tools: merged, now, run, sleep, chainHead };
}

async function git(run, cwd, args) {
  return run('git', args, { cwd });
}

/**
 * fixer (Tirion): one fix attempt for a still-broken issue, in the issue's worktree at the fork's latest dev.
 *   1. The ledger record must have verdict 'still_broken' and a proofFile, else outcome 'no_fix' 'not_fixable'.
 *   2. `git fetch origin dev` in forkDir; tools.prepareWorktree; a reused worktree is reset (tools.resetWorktree);
 *      then `git checkout --detach --force origin/dev` in it. A failure → 'no_fix' 'worktree:<step>'.
 *   3. tools.runTirion({ role: 'fixer', issue, nightId, cwd, prompt: buildFixerPrompt({ issue: <title and body from
 *      tools.fetchIssue>, testSource, retryReason, findings, failedChecks } from the previous fix_judge), model:
 *      fixerModel, ..., hooksConfig (with guardHook) }), so a forbidden edit is refused as it happens.
 *   4. `git add --intent-to-add --all` and `git diff --no-color HEAD`: parseUnifiedDiff, then guardDiff({ role:
 *      'fixer', changes, allowed: [] }). No change → 'no_fix' 'no_change'; violations → 'no_fix'
 *      'guard:<rules joined by ,>'; more than MAX_FIX_ADDED_LINES added lines → 'no_fix' 'too_large'; else 'changed'.
 * @param {{ issue: number, judge: object|null }} args  judge: the previous fix_judge output (retry true) or null.
 * @param {ReturnType<typeof createFixDeps>} deps
 * @param {{ signal?: AbortSignal }} [ctx]
 * @returns {Promise<{ attempt: number, outcome: 'changed'|'no_fix', reason: string|null, paths: string[],
 *   proofFile: string|null, tz: string|null, addedLines: number, costUsd: number, modelRequests: number|null,
 *   summary: string }>}  tz: the record's zone (record.tz when a non-empty string, else null) for a still_broken
 *   record with a proofFile; always null for 'not_fixable' (whatever the record holds); fix_pr runs the regression
 *   test in it.
 * @throws {TypeError} issue not a positive integer; judge given without retry true, or an attempt past MAX_FIX_ATTEMPTS.
 */
export async function fixerStep(args, deps, ctx) {
  const { issue, judge = null } = args ?? {};
  checkIssueArg(issue);
  if (judge !== null && (!isPlainObject(judge) || judge.retry !== true)) throw new TypeError('judge must be null or ask for a retry');
  const attempt = judge === null ? 1 : judge.attempt + 1;
  if (!isPositiveInt(attempt) || attempt > MAX_FIX_ATTEMPTS) throw new TypeError(`attempt ${attempt} exceeds ${MAX_FIX_ATTEMPTS}`);
  const { config, tools, run } = deps;
  const base = { attempt, paths: [], proofFile: null, tz: null, addedLines: 0, costUsd: 0, modelRequests: null };
  const noFix = (reason, extra = {}) => ({ ...base, ...extra, outcome: 'no_fix', reason, summary: `no_fix attempt ${attempt}: ${reason}` });
  const record = await tools.readRecord({ dir: config.ledgerDir, issue });
  if (record?.verdict !== 'still_broken' || typeof record.proofFile !== 'string') return noFix('not_fixable');
  base.tz = typeof record.tz === 'string' && record.tz !== '' ? record.tz : null;
  const proofFile = path.join(config.root, record.proofFile);
  const fetched = await git(run, config.forkDir, ['fetch', '--no-tags', 'origin', 'dev']);
  if (fetched.code !== 0) return noFix('worktree:fetch');
  const prepared = await tools.prepareWorktree({ forkDir: config.forkDir, workRoot: config.workRoot, issue, run });
  if (prepared.outcome === 'failed') return noFix(`worktree:${prepared.step}`);
  if (prepared.outcome === 'reused') {
    const reset = await tools.resetWorktree({ dir: prepared.dir, run });
    if (reset.outcome !== 'clean') return noFix('worktree:reset');
  }
  const checkout = await git(run, prepared.dir, ['checkout', '--detach', '--force', 'origin/dev']);
  if (checkout.code !== 0) return noFix('worktree:checkout');

  const issueData = await tools.fetchIssue({ number: issue, token: config.token, fetch: config.fetch, cacheDir: config.cacheDir });
  const testSource = await readFile(proofFile, 'utf8');
  const prompt = buildFixerPrompt({
    issue: { number: issue, title: String(issueData?.issue?.title ?? record.title ?? ''), body: String(issueData?.issue?.body ?? '') },
    testSource, retryReason: judge?.reason ?? null,
    findings: Array.isArray(judge?.findings) ? judge.findings : [], failedChecks: Array.isArray(judge?.failedChecks) ? judge.failedChecks : [],
  });
  const result = await tools.runTirion({
    role: 'fixer', issue, nightId: config.nightId, cwd: prepared.dir, prompt, model: config.fixerModel,
    providerProfile: config.providerProfile, timeoutSec: config.fixerTimeoutSec, maxRequests: config.fixerMaxRequests,
    costCapUsd: config.costCapUsd, tirionExe: config.tirionExe, signal: ctx?.signal,
    ...(config.guardHook ? {
      hooksConfig: hooksConfigFor({
        role: 'fixer', issue, worktree: prepared.dir, logFile: refusalsFileFor(config.root, config.nightId), nodeExe: config.nodeExe,
      }),
    } : {}),
  });
  const spent = { costUsd: costOf(result), modelRequests: Number.isInteger(result?.modelRequests) ? result.modelRequests : null, proofFile };
  if (result?.outcome !== 'ok') return noFix(`tirion_${result?.outcome ?? 'failed'}`, spent);
  await git(run, prepared.dir, ['add', '--intent-to-add', '--all']);
  const diff = await git(run, prepared.dir, ['diff', '--no-color', 'HEAD']);
  if (diff.code !== 0) return noFix('worktree:diff', spent);
  const changes = parseUnifiedDiff(diff.stdout);
  if (changes.length === 0) return noFix('no_change', spent);
  const guarded = guardDiff({ role: 'fixer', changes, allowed: [] });
  if (!guarded.ok) return noFix(`guard:${[...new Set(guarded.violations.map((v) => v.rule))].join(',')}`, spent);
  const addedLines = changes.reduce((sum, c) => sum + c.added.length, 0);
  if (addedLines > MAX_FIX_ADDED_LINES) return noFix('too_large', { ...spent, addedLines });
  return {
    ...base, ...spent, outcome: 'changed', reason: null, paths: changes.map((c) => c.path), addedLines,
    summary: `changed attempt ${attempt}: ${changes.length} files, ${addedLines} lines`,
  };
}

/**
 * fix_pr (code): opens or updates the issue's fix PR (kind 'fix', nightId: config.nightId, the night whose confirmed
 * bugs are fixed, so branch nightshift/<nightId>/issue-<n>-fix): the changed
 * source files plus the regression test (tools.toForkTest of the proof with tz: fix.tz, the record's zone, so a zone
 * other than UTC is set by the test itself; then tools.lintForkTest with the fork's ESLint; the formatted text is written
 * into the worktree), so CI shows the test pass with the fix. The PR body says a human merges it.
 * @param {{ issue: number, fix: object }} args  fix: a fixer output with outcome 'changed'.
 * @param {ReturnType<typeof createFixDeps>} deps
 * @returns {Promise<{ attempt: number, ready: boolean, outcome: string, number: number|null, url: string|null,
 *   headSha: string|null, reason: string|null, lintFindings: object[], summary: string }>}  ready false for 'refused',
 *   a proof the fork can't run ('not_converted', reason 'fork_test:<module>'), or a test the fork's ESLint still
 *   rejects ('lint_failed', reason 'fork_lint:<rules joined by ,>', lintFindings as open_pr's; summary 'lint_failed
 *   <reason>'). lintFindings is [] otherwise.
 * @throws {TypeError} issue not a positive integer; fix not a changed fixer output; fix.tz not an IANA zone (from
 *   toForkTest). lintForkTest's and openPr's errors pass through.
 */
export async function fixPrStep(args, deps) {
  const { issue, fix } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(fix) || fix.outcome !== 'changed' || !isPositiveInt(fix.attempt)) throw new TypeError('fix must be a changed fixer output');
  const { config, tools, run, chainHead } = deps;
  const worktree = path.join(config.workRoot, `issue-${issue}`);
  const notReady = { attempt: fix.attempt, ready: false, number: null, url: null, headSha: null, lintFindings: [] };
  const converted = tools.toForkTest({ source: await readFile(fix.proofFile, 'utf8'), issue, tz: fix.tz ?? null });
  if (!converted.ok) {
    return { ...notReady, outcome: 'not_converted', reason: `fork_test:${converted.module}`, summary: 'not_converted' };
  }
  const linted = await tools.lintForkTest({
    text: converted.text, path: converted.path, forkDir: config.forkDir, nodeExe: config.nodeExe, run,
  });
  if (!linted.ok) {
    const lintFindings = proofLintFindings(linted.errors, converted.bodyStartLine);
    const reason = `fork_lint:${[...new Set(lintFindings.map((f) => f.rule))].join(',')}`;
    return { ...notReady, outcome: 'lint_failed', reason, lintFindings, summary: `lint_failed ${reason}` };
  }
  const target = path.join(worktree, ...forkTestPath(issue).split('/'));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, linted.text, 'utf8');
  const opened = await tools.openPr({
    issue, kind: 'fix', nightId: config.nightId, worktree, paths: [...fix.paths, converted.path], title: `fix: dayjs issue ${issue} (Still Broken?, waits for a human)`,
    body: buildPrBody({ issue, kind: 'fix', summary: fix.summary, chainHead: chainHead() ?? null }),
    tirionExe: config.tirionExe, token: config.token, fetch: config.fetch, forkRepo: config.forkRepo, run,
  });
  return {
    attempt: fix.attempt, ready: opened.outcome !== 'refused', outcome: opened.outcome, number: opened.number, url: opened.url,
    headSha: opened.headSha, reason: opened.reason, lintFindings: [], summary: opened.summary,
  };
}

/**
 * fix_gate (code): the fix passes only when SonarQube passes its PR (gate OK, no open issue, for the head commit) AND
 * the fork's CI passes on that commit (the regression test passes and nothing else breaks).
 *   tools.sonarGate(...) not 'passed' → ok false, reason 'sonar_<its reason>'. Then tools.ciState polled every
 *   gateIntervalMs until not pending: 'failed' → reason 'ci_failed' with failedChecks (names of runs not success,
 *   neutral or skipped); still pending after mergeTimeoutMs → 'ci_timeout'; 'passed' → ok true, reason 'ok'.
 * @param {{ issue: number, pr: object }} args  pr: a ready fix_pr output.
 * @param {ReturnType<typeof createFixDeps>} deps
 * @returns {Promise<{ attempt: number, ok: boolean, reason: string, findings: object[], failedChecks: string[],
 *   summary: string }>}
 * @throws {TypeError} issue not a positive integer; pr not ready. Tool errors pass through.
 */
export async function fixGateStep(args, deps) {
  const { issue, pr } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(pr) || pr.ready !== true || !isPositiveInt(pr.number)) throw new TypeError('pr must be a ready fix_pr output');
  const { config, tools, now, sleep } = deps;
  const done = (ok, reason, findings = [], failedChecks = []) => ({
    attempt: pr.attempt, ok, reason, findings, failedChecks, summary: ok ? 'passed' : `failed ${reason}`,
  });
  const gate = await tools.sonarGate({
    projectKey: config.sonarProjectKey, pullRequest: pr.number, headSha: pr.headSha, token: config.sonarToken,
    fetch: config.fetch, now, sleep, timeoutMs: config.gateTimeoutMs, intervalMs: config.gateIntervalMs,
  });
  if (gate.outcome !== 'passed') {
    return done(false, `sonar_${gate.reason}`, (gate.issues ?? []).slice(0, 10).map((i) => ({ rule: i.rule, line: i.line ?? null, message: i.message ?? '' })));
  }
  const started = now();
  const github = { token: config.token, fetch: config.fetch, forkRepo: config.forkRepo, sha: pr.headSha };
  let ci = await tools.ciState(github);
  while (ci.state === 'pending') {
    if (now() - started >= config.mergeTimeoutMs) return done(false, 'ci_timeout');
    await sleep(config.gateIntervalMs);
    ci = await tools.ciState(github);
  }
  if (ci.state === 'failed') {
    return done(false, 'ci_failed', [], ci.runs.filter((r) => !['success', 'neutral', 'skipped'].includes(r.conclusion)).map((r) => r.name));
  }
  return done(true, 'ok');
}

/**
 * fix_judge (code): ends the fix loop or sends the Fixer back with the reason (at most MAX_FIX_ATTEMPTS tries).
 *   cause: the fixer's 'no_fix' reason; else the PR's reason when not ready ('pr_failed:<reason>'); else the gate's
 *   reason when not ok. No cause → final, outcome 'opened' (the PR waits for a human). A cause → retry while attempt
 *   < MAX_FIX_ATTEMPTS and the cause is not 'not_fixable' or 'pr_failed:fork_lint...' (the regression test is the
 *   proof, which the Fixer may not change, so another try can't help); else final with outcome 'gate_failed' when a PR exists,
 *   'refused' for a guard or secrets refusal ('guard:...' / 'pr_failed:secrets_scan...'), else 'no_fix'.
 * @param {{ issue: number, fix: object, pr: object|null, gate: object|null, prev: object|null }} args
 * @returns {Promise<{ attempt: number, retry: boolean, final: boolean, outcome: string|null, reason: string|null,
 *   findings: object[], failedChecks: string[], pr: { number: number, url: string }|null, totalCostUsd: number,
 *   summary: string }>}
 * @throws {TypeError} issue not a positive integer; fix without a valid attempt.
 */
export async function fixJudgeStep(args) {
  const { issue, fix, prev = null } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(fix) || !isPositiveInt(fix.attempt)) throw new TypeError('fix must be a fixer output');
  const { attempt } = fix;
  const pr = sameAttempt(args.pr, attempt);
  const gate = sameAttempt(args.gate, attempt);
  let cause = null;
  if (fix.outcome !== 'changed') cause = fix.reason ?? 'no_fix';
  else if (!pr?.ready) cause = `pr_failed:${pr?.reason ?? 'missing'}`;
  else if (!gate?.ok) cause = gate?.reason ?? 'gate_missing';
  const earlier = sameAttempt(prev, attempt - 1);
  const totalCostUsd = (typeof earlier?.totalCostUsd === 'number' ? earlier.totalCostUsd : 0) + costOf(fix);
  const prView = pr?.ready && isPositiveInt(pr.number) ? { number: pr.number, url: pr.url } : (earlier?.pr ?? null);
  const retry = cause !== null && attempt < MAX_FIX_ATTEMPTS && cause !== 'not_fixable' && !cause.startsWith('pr_failed:fork_lint');
  let outcome = null;
  if (!retry) {
    if (cause === null) outcome = 'opened';
    else if (cause.startsWith('guard:') || cause.startsWith('pr_failed:secrets_scan')) outcome = 'refused';
    else outcome = prView ? 'gate_failed' : 'no_fix';
  }
  return {
    attempt, retry, final: !retry, outcome, reason: cause, findings: Array.isArray(gate?.findings) ? gate.findings : [],
    failedChecks: Array.isArray(gate?.failedChecks) ? gate.failedChecks : [], pr: prView, totalCostUsd,
    summary: retry ? `retry ${cause}` : `${outcome}${cause ? ` ${cause}` : ''}`,
  };
}

/**
 * fix_clerk (code): writes the fix result into the issue's ledger record as gate.fix = { outcome, reason, pr,
 * attempts, costUsd }, keeping every other field (and the rest of gate). A missing record is left alone.
 * @param {{ issue: number, judge: object }} args  judge: a final fix_judge output.
 * @param {ReturnType<typeof createFixDeps>} deps
 * @returns {Promise<{ outcome: 'recorded'|'no_record', fix: object|null, summary: string }>}
 * @throws {TypeError} issue not a positive integer; judge not final.
 */
export async function fixClerkStep(args, deps) {
  const { issue, judge } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(judge) || judge.final !== true) throw new TypeError('judge must be a final fix_judge output');
  const { config, tools, now } = deps;
  const record = await tools.readRecord({ dir: config.ledgerDir, issue });
  if (!record) return { outcome: 'no_record', fix: null, summary: 'no_record' };
  const fix = JSON.parse(JSON.stringify({
    outcome: judge.outcome, reason: judge.reason, pr: judge.pr, attempts: judge.attempt, costUsd: judge.totalCostUsd,
  }));
  await tools.writeRecord({ dir: config.ledgerDir, now, record: { ...record, gate: { ...(isPlainObject(record.gate) ? record.gate : {}), fix } } });
  return { outcome: 'recorded', fix, summary: `recorded fix ${fix.outcome}` };
}

const FIX = '{{nodes.fixer.content}}';
const FIX_PR = '{{nodes.fix_pr.content}}';
const FIX_GATE = '{{nodes.fix_gate.content}}';
const FIX_JUDGE = '{{nodes.fix_judge.content}}';

const FIX_SPECS = Object.freeze({
  fixer: { run: fixerStep, args: { issue: '{{input.issue}}', judge: FIX_JUDGE }, annotations: { idempotent: true, destructive: true, risk: 'medium' } },
  fix_pr: { run: fixPrStep, args: { issue: '{{input.issue}}', fix: FIX }, annotations: { idempotent: true, destructive: true, openWorld: true, risk: 'medium' } },
  fix_gate: { run: fixGateStep, args: { issue: '{{input.issue}}', pr: FIX_PR }, annotations: { idempotent: true, readOnly: true, openWorld: true, risk: 'low' } },
  fix_judge: {
    run: fixJudgeStep, args: { issue: '{{input.issue}}', fix: FIX, pr: FIX_PR, gate: FIX_GATE, prev: FIX_JUDGE },
    annotations: { idempotent: true, readOnly: true, risk: 'low' },
  },
  fix_clerk: { run: fixClerkStep, args: { issue: '{{input.issue}}', judge: FIX_JUDGE }, annotations: { idempotent: true, destructive: true, risk: 'low' } },
});

/**
 * Builds the fix workflow for one issue (input { issue }, thread `fix-<n>`):
 *   input → fixer → fix_pr → fix_gate → fix_judge → fix_clerk → final; fixer → fix_judge when no change was made;
 *   fix_pr → fix_judge when the PR is not ready; fix_judge → fixer the one loop edge (until retry is false,
 *   maxPasses MAX_FIX_ATTEMPTS). Step timeouts: fixer fixerTimeoutSec*1000 + 120000, fix_pr 180000, fix_gate
 *   gateTimeoutMs + mergeTimeoutMs + 60000, fix_judge 30000, fix_clerk 60000; one attempt each (fix_pr and
 *   fix_gate two: both talk to GitHub, whose failed replies throw, and both are safe to rerun).
 * @param {object} deps  As createFixDeps. Pass `deps.diagramOnly: true` to build it without running anything (no
 *   config needed).
 * @returns {{ workflow: object }} defineWorkflow's result; workflow.id FIX_WORKFLOW_ID.
 * @throws {TypeError} as createFixDeps.
 */
export function buildFixWorkflow(deps) {
  const fixDeps = deps?.diagramOnly ? null : createFixDeps(deps);
  const c = fixDeps?.config ?? { fixerTimeoutSec: 900, gateTimeoutMs: 480_000, mergeTimeoutMs: 600_000 };
  const timeouts = {
    fixer: c.fixerTimeoutSec * 1000 + 120_000, fix_pr: 180_000, fix_gate: c.gateTimeoutMs + c.mergeTimeoutMs + 60_000,
    fix_judge: 30_000, fix_clerk: 60_000,
  };
  const steps = FIX_STEP_IDS.map((id) => toolStep(id, {
    name: `nightshift_${id}`, description: id, inputSchema: { type: 'object', additionalProperties: true },
    annotations: { ...FIX_SPECS[id].annotations },
    execute: fixDeps ? (args, ctx) => FIX_SPECS[id].run(args, fixDeps, ctx) : async () => { throw new Error('diagram-only fix workflow'); },
  }, {
    label: id, description: id, arguments: FIX_SPECS[id].args, retry: { maxAttempts: ['fix_pr', 'fix_gate'].includes(id) ? 2 : 1, backoffMs: 10_000 },
    config: { timeout: timeouts[id] },
  }));
  const is = (p, equals) => ({ condition: { path: p, equals } });
  return defineWorkflow({
    id: FIX_WORKFLOW_ID, name: 'NightShift fix', description: 'Fixes one confirmed dayjs bug; the PR waits for a human.',
    steps: [inputStep(), ...steps, outputStep('final', { inputFrom: 'nodes.fix_clerk.content' })],
    edges: [
      workflowEdge('input', 'fixer'),
      workflowEdge('fixer', 'fix_pr', { ...is('output.content.outcome', 'changed'), label: 'changed' }),
      workflowEdge('fixer', 'fix_judge', { kind: 'fallback', label: 'no fix' }),
      workflowEdge('fix_pr', 'fix_gate', { ...is('output.content.ready', true), label: 'PR ready' }),
      workflowEdge('fix_pr', 'fix_judge', { kind: 'fallback', label: 'no PR' }),
      workflowEdge('fix_gate', 'fix_judge'),
      workflowLoopEdge('fix_judge', 'fixer', { until: { path: 'output.content.retry', equals: false }, maxPasses: MAX_FIX_ATTEMPTS, label: 'retry' }),
      workflowEdge('fix_judge', 'fix_clerk', { ...is('output.content.retry', false), label: 'final' }),
      workflowEdge('fix_clerk', 'final'),
    ],
  });
}

/**
 * The most runs one fix thread can make (Omega's workflowLoopCeiling). Pure.
 * @returns {{ nodeRuns: Record<string, number>, maxStepRuns: number }}  fixer, fix_pr, fix_gate and fix_judge at most
 *   3 each; maxStepRuns well below the default maxSupersteps of 64.
 */
export function fixWorkflowCeiling() {
  const { nodeRuns, maxStepRuns } = workflowLoopCeiling(buildFixWorkflow({ diagramOnly: true }).workflow);
  return { nodeRuns: { ...nodeRuns }, maxStepRuns };
}

/**
 * The issues of one night the Fixer should try: those named in its log whose ledger record is 'still_broken', went
 * through the SonarQube gate (gate.mode 'sonar') and has no gate.fix yet; ascending. Pure.
 * @param {{ logText: string, records: object[] }} input
 * @returns {number[]}
 * @example fixCandidates({ logText, records: [{ issue: 929, verdict: 'still_broken', gate: { mode: 'sonar' } }] })  // → [929] when the log names #929
 */
export function fixCandidates(input) {
  const { logText, records } = input ?? {};
  if (typeof logText !== 'string' || !Array.isArray(records)) throw new TypeError('logText must be a string and records an array');
  const named = new Set(parseNightLog(logText).lines.map((l) => l.issue).filter((n) => n !== null));
  return records.filter((r) => named.has(r?.issue) && r.verdict === 'still_broken' && r.gate?.mode === 'sonar' && !r.gate.fix)
    .map((r) => r.issue).sort((a, b) => a - b);
}

/**
 * The fix pass after a night (`npm run fix -- --night-id <id>`): for each fixCandidates issue, runs the fix workflow
 * on thread `fix-<n>`, restart-safe like the night (a finished thread is skipped; a running one resumes), under the
 * machine-wide night lock. Its log is `runs/<nightId>-fix.log`, chained in its own audit chain (auditDir(root,
 * '<nightId>-fix')), one line per step attempt; its state `runs/state/<nightId>-fix.sqlite`. Stops cleanly at the
 * budget (budgetStop with budgetUsd), logging 'budget_stop'. Like the night, a restart keeps counting what the fix
 * pass already spent: spent starts at costFromLog(runs/<nightId>-fix.log), so costUsd and the budget are cumulative.
 * @param {object} input
 * @param {string} input.nightId  The night whose confirmed bugs are tried (at most 60 characters, so '<id>-fix' is a
 *   valid id).
 * @param {object} input.config  As createFixDeps's config (root absolute).
 * @param {number} input.budgetUsd  > 0.  @param {string} input.auditKey
 * @param {() => number} [input.now=Date.now]  @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.deps]  Replacements: tools, run, sleep, readText, takeLock, openAuditChain, appendLog,
 *   openStore, createOmega, createWorkflowCheckpointer, listRecords.
 * @returns {Promise<{ exitCode: 0|1|2, reason: 'done'|'budget'|'night_already_running', issues: number[],
 *   results: Array<{ issue: number, status: string }>, costUsd: number }>}  exitCode 1 when a fix thread failed.
 * @throws {TypeError} for bad input (as createFixDeps; nightId; budgetUsd).
 */
export async function runFixes(input) {
  const { nightId, config, budgetUsd, auditKey, now = Date.now, print = console.log } = input ?? {};
  if (typeof nightId !== 'string' || nightId.length > 60) throw new TypeError(`invalid nightId: ${nightId}`);
  if (typeof budgetUsd !== 'number' || !Number.isFinite(budgetUsd) || budgetUsd <= 0) throw new TypeError('budgetUsd must be a positive finite number');
  const deps = {
    readText: (file) => readFile(file, 'utf8'), takeLock, openAuditChain, appendLog, createOmega, createWorkflowCheckpointer,
    openStore: (file) => SqliteWorkflowRunStore.open(file), listRecords, ...input.deps,
  };
  const fixNight = `${nightId}-fix`;
  let lastAudit = null;
  const workflow = buildFixWorkflow({
    config: { ...config, nightId }, tools: deps.tools, now, ...(deps.run ? { run: deps.run } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}), chainHead: () => lastAudit,
  });
  const root = config.root;
  const { runsDir, ledgerDir } = projectDirs(root);
  let logText;
  try {
    logText = await deps.readText(path.join(runsDir, `${nightId}.log`));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    logText = '';
  }
  const issues = fixCandidates({ logText, records: await deps.listRecords({ dir: ledgerDir }) });
  await mkdir(path.join(root, 'runs', 'state'), { recursive: true });
  let nightLock;
  try {
    nightLock = await deps.takeLock({ lock: path.join(root, NIGHT_LOCK), now });
  } catch (error) {
    if (error?.code !== 'EAUDITLOCKED') throw error;
    print(`error: night_already_running (${error.message})`);
    return { exitCode: 2, reason: 'night_already_running', issues, results: [], costUsd: 0 };
  }
  let chain;
  let store;
  let spent = 0;
  let reason = 'done';
  const results = [];
  try {
    chain = await deps.openAuditChain({ dir: auditDir(root, fixNight), key: auditKey, now });
    try {
      spent = costFromLog(await deps.readText(path.join(runsDir, `${fixNight}.log`)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const chained = createNightLog({ runsDir, nightId: fixNight, chain, now, appendLog: deps.appendLog });
    const log = {
      ...chained,
      write: async (entry) => {
        const written = await chained.write(entry);
        if (Number.isInteger(written?.audit?.index)) lastAudit = { index: written.audit.index, hash: written.audit.hash };
        return written;
      },
    };
    store = await deps.openStore(path.join(root, 'runs', 'state', `${fixNight}.sqlite`));
    const checkpointer = deps.createWorkflowCheckpointer({ store, durability: 'sync' });
    const app = deps.createOmega({ journal: false });
    await log.write({ issue: null, step: 'fix_start', result: `issues ${issues.join(',') || 'none'}; budget $${budgetUsd.toFixed(4)}` });
    for (const issue of issues) {
      const stop = budgetStop({ spentUsd: spent, limitUsd: budgetUsd });
      if (stop.stop) {
        reason = 'budget';
        await log.write({ issue: null, step: 'budget_stop', result: stop.summary });
        break;
      }
      const threadId = `fix-${issue}`;
      const state = await app.getWorkflowState(threadId, { checkpointer });
      if (state && ['succeeded', 'failed', 'refused'].includes(state.status)) {
        results.push({ issue, status: state.status });
        continue;
      }
      const onEvent = createStepEventHandler({ issue, log, onStepCost: (cost) => { spent += cost; } });
      let status;
      try {
        status = (await app.runWorkflow(workflow, { issue }, { threadId, checkpointer, onEvent })).status;
      } catch (error) {
        status = 'error';
        await log.write({ issue, step: 'issue_error', result: error.message });
      }
      results.push({ issue, status });
      await log.write({ issue, step: 'fix_end', result: status });
    }
    await log.write({ issue: null, step: 'fix_stop', result: `${reason}: ${results.length} of ${issues.length} issues` });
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
  print(`fix ${nightId} stopped (${reason}): ${results.filter((r) => r.status === 'succeeded').length} done of ${issues.length}`);
  return { exitCode: results.some((r) => r.status !== 'succeeded') ? 1 : 0, reason, issues, results, costUsd: spent };
}
