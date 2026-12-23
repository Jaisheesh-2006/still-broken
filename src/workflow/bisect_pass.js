import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineWorkflow, inputStep, outputStep, toolStep, workflowEdge } from '@future-agi/omega-core';
import { bisectCommit } from '../tools/bisect_commit.js';
import { groupDuplicates } from '../tools/group_duplicates.js';
import { listRecords, newestRecords, readRecord, updateRecord } from '../tools/ledger.js';
import { defaultRun, prepareWorktree, removeWorktree, resetWorktree } from '../tools/worktree.js';
import { runMorningPass } from './morning_pass.js';
import { checkStepConfig } from './steps.js';

/** The workflow id Omega records every bisect under; threads are `bisect-<n>`. */
export const BISECT_WORKFLOW_ID = 'nightshift-bisect';

/** The step ids of the bisect workflow, in flow order. */
export const BISECT_STEP_IDS = Object.freeze(['bisect', 'bisect_clerk']);

/** The longest night id the pass takes, so '<nightId>-bisect' is one too. */
export const MAX_BISECT_NIGHT_ID = 57;

/** The real modules the pass uses; deps.tools replaces any of them. */
export const REAL_BISECT_TOOLS = Object.freeze({
  readRecord, listRecords, newestRecords, updateRecord, prepareWorktree, resetWorktree, removeWorktree, bisectCommit,
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;

function checkIssueArg(issue) {
  if (!isPositiveInt(issue)) throw new TypeError(`issue must be a positive integer, got ${issue}`);
}

/**
 * The dependencies of the bisect steps. Pure apart from defaults.
 * @param {object} deps
 * @param {object} deps.config  checkStepConfig's input; nightId is the night whose fixed issues are bisected, at most
 *   MAX_BISECT_NIGHT_ID (57) characters.
 * @param {Partial<typeof REAL_BISECT_TOOLS>} [deps.tools]  @param {() => number} [deps.now=Date.now]
 * @param {Function} [deps.run=defaultRun]  Process runner for git.
 * @returns {{ config: object, tools: object, now: () => number, run: Function }}
 * @throws {TypeError} as checkStepConfig; a longer nightId ('nightId must be at most 57 characters'); tools not an object, a
 *   tool, now or run that is not a function.
 */
export function createBisectDeps(deps) {
  const { config, tools = {}, now = Date.now, run = defaultRun } = deps ?? {};
  const checked = checkStepConfig(config);
  if (checked.nightId.length > MAX_BISECT_NIGHT_ID) throw new TypeError(`nightId must be at most ${MAX_BISECT_NIGHT_ID} characters`);
  if (!isPlainObject(tools)) throw new TypeError('tools must be an object');
  const merged = { ...REAL_BISECT_TOOLS, ...tools };
  for (const [name, fn] of [...Object.entries(merged), ['now', now], ['run', run]]) {
    if (typeof fn !== 'function') throw new TypeError(`${name} must be a function`);
  }
  return { config: checked, tools: merged, now, run };
}

/**
 * bisect (code, no model): finds the fixing commit of one already-fixed issue (bisectCommit) in a throwaway worktree of the fork,
 * `<workRoot>/bisect/issue-<n>`, removed afterwards.
 *   The range is the record's last { kind: 'fix_search' } run: lastBad and firstGood. The proof is path.join(root,
 *   record.proofFile), the zone record.tz ('UTC' without one).
 * @param {{ issue: number }} args  @param {ReturnType<typeof createBisectDeps>} deps
 * @returns {Promise<{ outcome: 'found'|'version_level'|'not_checked', commit: string|null, reason: string|null, summary: string }>}
 *   'not_checked': 'not_fixed' (no record, or its verdict is not already_fixed). 'version_level' (the record stays version-level,
 *   with this reason): 'no_range' (no fix_search run), 'no_proof' (no proofFile, or the file is missing),
 *   'worktree:<git step>' (it can't be prepared) or 'worktree:<reason>' (a reused one can't be reset), and every
 *   bisectCommit reason. summary: bisectCommit's, or '<outcome> <reason>'.
 * @throws {TypeError} issue not a positive integer. bisectCommit's errors pass through (the step's retry runs it again and
 *   continues from the saved outcomes); the worktree is removed first.
 * @example await bisectStep({ issue: 1272 }, deps)  // → { outcome: 'found', commit: '<40 hex>', reason: null, summary: 'found 1a2b3c4d5e (7 commits tested)' }
 */
export async function bisectStep(args, deps) {
  const { issue } = args ?? {};
  checkIssueArg(issue);
  const { config, tools, now, run } = deps;
  const none = (outcome, reason) => ({ outcome, commit: null, reason, summary: `${outcome} ${reason}` });
  const record = await tools.readRecord({ dir: config.ledgerDir, issue });
  if (record?.verdict !== 'already_fixed') return none('not_checked', 'not_fixed');
  const range = (Array.isArray(record.runs) ? record.runs : []).filter((r) => r?.kind === 'fix_search').at(-1);
  if (typeof range?.lastBad !== 'string' || typeof range.firstGood !== 'string') return none('version_level', 'no_range');
  const proofFile = typeof record.proofFile === 'string' ? path.join(config.root, record.proofFile) : null;
  if (proofFile === null || !existsSync(proofFile)) return none('version_level', 'no_proof');
  const prepared = await tools.prepareWorktree({ forkDir: config.forkDir, workRoot: path.join(config.workRoot, 'bisect'), issue, run });
  if (prepared.outcome === 'failed') return none('version_level', `worktree:${prepared.step}`);
  try {
    if (prepared.outcome === 'reused') {
      const reset = await tools.resetWorktree({ dir: prepared.dir, run });
      if (reset.outcome !== 'clean') return none('version_level', `worktree:${reset.reason}`);
    }
    const { outcome, commit, reason, summary } = await tools.bisectCommit({
      issue, worktree: prepared.dir, forkDir: config.forkDir, cacheDir: config.cacheDir, proofFile, tz: record.tz || 'UTC',
      lastBad: range.lastBad, firstGood: range.firstGood, now, run, nodeExe: config.nodeExe,
    });
    return { outcome, commit, reason, summary };
  } finally {
    await tools.removeWorktree({ forkDir: config.forkDir, dir: prepared.dir, run });
  }
}

/**
 * bisect_clerk (code): writes the result into the issue's record of this night. The verdict never changes here.
 *   'found' → commit, and the record's { kind: 'level' } runs become one { kind: 'level', level: 'commit', note: 'commit level:
 *   fixed by <commit>' }; sameFixAs = the lowest issue below this one that the same commit fixed (groupDuplicates over this
 *   issue and the newest 'already_fixed' record of every other issue from any night, newestRecords, counted only when that record names a commit), or
 *   null.
 *   'version_level' → commit null, sameFixAs null, and one { kind: 'level', level: 'version', note: 'version level: <reason>' }.
 *   'not_checked' → nothing is written.
 * @param {{ issue: number, bisect: object }} args  bisect: a bisect step output.
 * @param {ReturnType<typeof createBisectDeps>} deps
 * @returns {Promise<{ outcome: 'recorded'|'not_checked', commit: string|null, sameFixAs: number|null, summary: string }>}  summary:
 *   'recorded <commit>', plus ', same fix as #<n>'; 'recorded version level: <reason>'; or 'not_checked'.
 * @throws {TypeError} issue not a positive integer; bisect missing.
 * @example await bisectClerkStep({ issue: 1300, bisect: { outcome: 'found', commit, ... } }, deps)  // #1272 has the same commit
 *   // → { outcome: 'recorded', commit, sameFixAs: 1272, summary: 'recorded <commit>, same fix as #1272' }; both stay already_fixed
 */
export async function bisectClerkStep(args, deps) {
  const { issue, bisect } = args ?? {};
  checkIssueArg(issue);
  if (!isPlainObject(bisect)) throw new TypeError('bisect must be a bisect step output');
  const { config, tools, now } = deps;
  const nothing = { outcome: 'not_checked', commit: null, sameFixAs: null, summary: 'not_checked' };
  if (bisect.outcome === 'not_checked') return nothing;
  const record = await tools.readRecord({ dir: config.ledgerDir, issue });
  if (!record) return nothing;
  const commit = bisect.outcome === 'found' ? String(bisect.commit) : null;
  const level = commit
    ? { kind: 'level', level: 'commit', note: `commit level: fixed by ${commit}` }
    : { kind: 'level', level: 'version', note: `version level: ${bisect.reason}` };
  let sameFixAs = null;
  if (commit) {
    const fixed = (await tools.newestRecords({ ledgerRoot: config.ledgerRoot, verdict: 'already_fixed' }))
      .filter((r) => r.issue !== issue && typeof r.commit === 'string');
    sameFixAs = groupDuplicates([...fixed.map((r) => ({ issue: r.issue, commit: r.commit })), { issue, commit }]).sameAs[issue] ?? null;
  }
  const runs = (Array.isArray(record.runs) ? record.runs : []).filter((r) => r?.kind !== 'level');
  await tools.updateRecord({ dir: config.ledgerDir, issue, now, patch: { commit, sameFixAs, runs: [...runs, level] } });
  const same = sameFixAs === null ? '' : `, same fix as #${sameFixAs}`;
  return { outcome: 'recorded', commit, sameFixAs, summary: commit ? `recorded ${commit}${same}` : `recorded version level: ${bisect.reason}` };
}

const BISECT_SPECS = Object.freeze({
  bisect: { run: bisectStep, args: { issue: '{{input.issue}}' }, timeout: 1_800_000, attempts: 2, annotations: { idempotent: true, destructive: true, risk: 'medium' } },
  bisect_clerk: {
    run: bisectClerkStep, args: { issue: '{{input.issue}}', bisect: '{{nodes.bisect.content}}' }, timeout: 60_000, attempts: 1,
    annotations: { idempotent: true, destructive: true, risk: 'low' },
  },
});

/**
 * Builds the workflow of one issue (input { issue }): input → bisect → bisect_clerk → final. Step timeouts: bisect 1800000 with
 * two attempts, bisect_clerk 60000 with one.
 * @param {object} deps  As createBisectDeps.
 * @returns {{ workflow: object }} defineWorkflow's result; workflow.id BISECT_WORKFLOW_ID.
 * @throws {TypeError} as createBisectDeps.
 */
export function buildBisectWorkflow(deps) {
  const stepDeps = createBisectDeps(deps);
  const steps = BISECT_STEP_IDS.map((id) => toolStep(id, {
    name: `nightshift_${id}`, description: id, inputSchema: { type: 'object', additionalProperties: true },
    annotations: { ...BISECT_SPECS[id].annotations }, execute: (args) => BISECT_SPECS[id].run(args, stepDeps),
  }, {
    label: id, description: id, arguments: BISECT_SPECS[id].args, retry: { maxAttempts: BISECT_SPECS[id].attempts, backoffMs: 5_000 },
    config: { timeout: BISECT_SPECS[id].timeout },
  }));
  return defineWorkflow({
    id: BISECT_WORKFLOW_ID, name: 'NightShift bisect', description: 'Finds the dayjs commit that fixed one issue.',
    steps: [inputStep(), ...steps, outputStep('final', { inputFrom: 'nodes.bisect_clerk.content' })],
    edges: [workflowEdge('input', 'bisect'), workflowEdge('bisect', 'bisect_clerk'), workflowEdge('bisect_clerk', 'final')],
  });
}

/**
 * The bisect, a morning pass (`npm run bisect -- --night-id <id>`; morning_pass.js's rules apply, pass 'bisect', no budget because
 * it calls no model). Runs one workflow per record of the night with verdict 'already_fixed' and no commit, by issue ascending,
 * on thread `bisect-<n>`. Start line: 'issues <n>,<n>,...' ('issues none').
 * @param {object} input
 * @param {string} input.nightId  At most MAX_BISECT_NIGHT_ID characters.
 * @param {object} input.config  As createBisectDeps's config (root absolute).  @param {string} input.auditKey
 * @param {() => number} [input.now=Date.now]  @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.deps]  Replacements: tools (REAL_BISECT_TOOLS), run, and runMorningPass's deps.
 * @returns {Promise<{ exitCode: 0|1|2, reason: string, issues: number[], commits: Record<string, string> }>}  commits: this
 *   night's already_fixed records that name a commit after the pass, issue → commit ({} when the lock was held). Prints 'bisect
 *   <nightId> stopped (<reason>): <c> of <f> fixed issues name their commit' at the end.
 * @throws {TypeError} for bad input (as createBisectDeps).
 */
export async function runBisects(input) {
  const { nightId, config, auditKey, now = Date.now, print = console.log } = input ?? {};
  const { tools, run, ...passDeps } = input?.deps ?? {};
  const stepDeps = { config: { ...config, nightId }, now, ...(tools ? { tools } : {}), ...(run ? { run } : {}) };
  const deps = createBisectDeps(stepDeps);
  const workflow = buildBisectWorkflow(stepDeps);
  const { ledgerDir, root } = deps.config;
  const fixedRecords = async () => (await deps.tools.listRecords({ dir: ledgerDir })).filter((r) => r.verdict === 'already_fixed');
  const issues = (await fixedRecords()).filter((r) => !r.commit).map((r) => r.issue);
  const result = await runMorningPass({
    nightId, pass: 'bisect', root, auditKey, workflow, budgetUsd: null, now, print, deps: passDeps,
    items: issues.map((issue) => ({ threadId: `bisect-${issue}`, issue, input: { issue } })), startLine: `issues ${issues.join(',') || 'none'}`,
  });
  if (result.reason === 'night_already_running') return { exitCode: result.exitCode, reason: result.reason, issues, commits: {} };
  const fixed = await fixedRecords();
  const commits = Object.fromEntries(fixed.filter((r) => typeof r.commit === 'string').map((r) => [r.issue, r.commit]));
  print(`bisect ${nightId} stopped (${result.reason}): ${Object.keys(commits).length} of ${fixed.length} fixed issues name their commit`);
  return { exitCode: result.exitCode, reason: result.reason, issues, commits };
}
