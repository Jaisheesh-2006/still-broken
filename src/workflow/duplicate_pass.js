import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { defineWorkflow, inputStep, outputStep, toolStep, workflowEdge } from '@future-agi/omega-core';
import { DUPLICATE_SCHEMA, buildDuplicatePrompt, parseDuplicateResult } from '../agents/duplicate.js';
import { requestsTag } from '../tools/budget.js';
import { checkProofSource, proofLiterals } from '../tools/check_test.js';
import { duplicatePairs, firstOriginal } from '../tools/duplicate_pairs.js';
import { fetchIssue, fetchLinks, mentionsIn } from '../tools/fetch_issues.js';
import { installVersion, npmVersions } from '../tools/install_version.js';
import { listRecords, newestRecord, newestRecords, readRecord, updateRecord } from '../tools/ledger.js';
import { runRepro } from '../tools/run_repro.js';
import { runTirion } from '../tools/run_tirion.js';
import { runMorningPass } from './morning_pass.js';
import { SCEPTIC_TRIES, checkStepConfig } from './steps.js';

/** The workflow id Omega records every pair under; threads are `dup-<newer>-<older>`. */
export const DUP_WORKFLOW_ID = 'nightshift-duplicate';

/** The step ids of the duplicate workflow, in flow order. */
export const DUP_STEP_IDS = Object.freeze(['dup_prove', 'dup_sceptic', 'dup_clerk']);

/** The longest night id the pass takes, so '<nightId>-dup-<older>' still fits a Tirion session id. */
export const MAX_DUP_NIGHT_ID = 50;

/** The real modules the pass uses; deps.tools replaces any of them. */
export const REAL_DUP_TOOLS = Object.freeze({
  readRecord, listRecords, newestRecord, newestRecords, updateRecord, fetchIssue, fetchLinks, npmVersions, installVersion,
  checkProofSource, runRepro, runTirion,
});

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const costOf = (r) => (typeof r?.costUsd === 'number' && Number.isFinite(r.costUsd) && r.costUsd >= 0 ? r.costUsd : 0);
const clip = (text, max = 300) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

function checkPair(args) {
  const { newer, older } = args ?? {};
  if (!isPositiveInt(newer) || !isPositiveInt(older) || older >= newer) throw new TypeError('newer and older must be issue numbers, older the lower');
  return { newer, older };
}

/**
 * The dependencies of the duplicate steps. Pure apart from defaults.
 * @param {object} deps
 * @param {object} deps.config  checkStepConfig's input; nightId is the night whose still-broken issues are checked, at most
 *   MAX_DUP_NIGHT_ID (50) characters.
 * @param {Partial<typeof REAL_DUP_TOOLS>} [deps.tools]  @param {() => number} [deps.now=Date.now]
 * @returns {{ config: object, tools: object, now: () => number }}
 * @throws {TypeError} as checkStepConfig; a longer nightId ('nightId must be at most 50 characters'); tools not an object, a
 *   tool or now that is not a function.
 */
export function createDupDeps(deps) {
  const { config, tools = {}, now = Date.now } = deps ?? {};
  const checked = checkStepConfig(config);
  if (checked.nightId.length > MAX_DUP_NIGHT_ID) throw new TypeError(`nightId must be at most ${MAX_DUP_NIGHT_ID} characters`);
  if (!isPlainObject(tools)) throw new TypeError('tools must be an object');
  const merged = { ...REAL_DUP_TOOLS, ...tools };
  for (const [name, fn] of Object.entries(merged)) if (typeof fn !== 'function') throw new TypeError(`tools.${name} must be a function`);
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  return { config: checked, tools: merged, now };
}

/**
 * The two records of a pair: the newer issue's from this night, and the older's newest still_broken one from any night, else its
 * newest duplicate one (a duplicate was confirmed as still broken before it was marked, and its proof is kept).
 */
async function pairRecords({ newer, older }, { config, tools }) {
  const find = (verdict) => tools.newestRecord({ ledgerRoot: config.ledgerRoot, issue: older, verdict });
  return [
    [newer, await tools.readRecord({ dir: config.ledgerDir, issue: newer }), ['still_broken']],
    [older, await find('still_broken') ?? await find('duplicate'), ['still_broken', 'duplicate']],
  ];
}

/**
 * dup_prove (code): both proofs must still fail today before the Sceptic is asked.
 *   The newer issue's record is this night's (readRecord in config.ledgerDir), the older's its newest 'still_broken' one from
 *   any night (newestRecord), or, when no night has one, its newest 'duplicate' one: an issue this pass has just marked a
 *   duplicate can still be the match for a third issue, and dup_clerk then points that one to the first original. Each proof (path.join(root, record.proofFile)) passes checkProofSource and runs once on
 *   npmVersions' latest version, in its record's tz ('UTC' without one). The newer issue is checked first; the first problem
 *   ends the step.
 * @param {{ newer: number, older: number }} args  Issue numbers, older the lower.
 * @param {ReturnType<typeof createDupDeps>} deps
 * @returns {Promise<{ outcome: 'both_fail'|'not_checked', reason: string|null, latest: string|null, proofs: string[],
 *   summary: string }>}  proofs: the two absolute proof paths, newer first ([] when not 'both_fail'). reason for
 *   'not_checked': 'no_record:<issue>' (no record, no proofFile, or the newer one is not still_broken), 'no_proof:<issue>'
 *   (the file is missing), 'unsafe_proof:<issue>', or '<run outcome>:<issue>' when a proof does not fail on an assertion
 *   today ('passed:596', 'crashed:596'). summary: 'both fail on <latest>' or 'not_checked <reason>'.
 * @throws {TypeError} for a bad pair. @throws {Error} 'install_failed:<version>' (the step's retry runs it again); npm
 *   errors pass through.
 * @example await dupProveStep({ newer: 1237, older: 596 }, deps)  // → { outcome: 'both_fail', reason: null, latest: '1.11.23', ... }
 */
export async function dupProveStep(args, deps) {
  const pair = checkPair(args);
  const { config, tools, now } = deps;
  const notChecked = (reason, latest = null) => ({ outcome: 'not_checked', reason, latest, proofs: [], summary: `not_checked ${reason}` });
  const sides = await pairRecords(pair, deps);
  for (const [issue, record, allowed] of sides) {
    if (!allowed.includes(record?.verdict) || typeof record.proofFile !== 'string') return notChecked(`no_record:${issue}`);
  }
  const { latest } = await tools.npmVersions({ fetch: config.fetch, cacheDir: config.cacheDir, now });
  const installed = await tools.installVersion({ version: latest, cacheDir: config.cacheDir });
  if (installed.outcome !== 'installed' && installed.outcome !== 'cached') throw new Error(`install_failed:${latest}`);
  const proofs = [];
  for (const [issue, record] of sides) {
    const file = path.join(config.root, record.proofFile);
    let source;
    try {
      source = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return notChecked(`no_proof:${issue}`, latest);
    }
    if (!tools.checkProofSource(source).ok) return notChecked(`unsafe_proof:${issue}`, latest);
    const run = await tools.runRepro({ testFile: file, versionDir: installed.dir, expectedVersion: latest, tz: record.tz || 'UTC' });
    if (run.outcome !== 'failed_assertion') return notChecked(`${run.outcome}:${issue}`, latest);
    proofs.push(file);
  }
  return { outcome: 'both_fail', reason: null, latest, proofs, summary: `both fail on ${latest}` };
}

/**
 * dup_sceptic (Tirion, the Sceptic's model, read-only): are the two issues the same bug?
 *   tools.runTirion({ role: 'sceptic', issue: newer, nightId: '<nightId>-dup-<older>' (so every pair has its own session, apart
 *   from the night's Sceptic), cwd: <workRoot>/issue-<newer>-duplicate (an empty folder, created), prompt:
 *   buildDuplicatePrompt of both issues (tools.fetchIssue) and both proofs, schema: DUPLICATE_SCHEMA, ... the Sceptic's
 *   limits }), then parseDuplicateResult; no valid answer → asked once more (SCEPTIC_TRIES).
 * @param {{ newer: number, older: number, prove: object }} args  prove: a dup_prove output with outcome 'both_fail'.
 * @param {ReturnType<typeof createDupDeps>} deps  @param {{ signal?: AbortSignal }} [ctx]
 * @returns {Promise<{ outcome: 'ok'|'no_answer', same: boolean, reason: string, costUsd: number, modelRequests: number|null,
 *   summary: string }>}  same is true only for a valid yes. An issue GitHub can't give → 'no_answer'
 *   'issue_unavailable:<issue>', Tirion not called. costUsd and modelRequests are summed over the calls. summary: 'same bug:
 *   <reason>', 'different: <reason>' or 'no answer: <reason>' (clipped to 300 characters), then requestsTag(modelRequests).
 * @throws {TypeError} for a bad pair, or prove not 'both_fail'.
 */
export async function dupScepticStep(args, deps, ctx) {
  const { newer, older } = checkPair(args);
  if (args.prove?.outcome !== 'both_fail') throw new TypeError("prove must be a dup_prove output with outcome 'both_fail'");
  const { config, tools, now } = deps;
  const done = (answer, costUsd = 0, modelRequests = null) => {
    let verb = 'no answer';
    if (answer.outcome === 'ok') verb = answer.same ? 'same bug' : 'different';
    return { ...answer, costUsd, modelRequests, summary: `${verb}: ${clip(answer.reason)}${requestsTag(modelRequests)}` };
  };
  const sides = [];
  for (const [i, issue] of [newer, older].entries()) {
    const found = await tools.fetchIssue({ number: issue, token: config.token, fetch: config.fetch, cacheDir: config.cacheDir, now });
    if (!isPlainObject(found?.issue)) return done({ outcome: 'no_answer', same: false, reason: `issue_unavailable:${issue}` });
    sides.push({
      issue: { number: issue, title: String(found.issue.title ?? ''), body: String(found.issue.body ?? '') },
      testSource: await readFile(args.prove.proofs[i], 'utf8'),
    });
  }
  const cwd = path.join(config.workRoot, `issue-${newer}-duplicate`);
  await mkdir(cwd, { recursive: true });
  const prompt = buildDuplicatePrompt({ newer: sides[0], older: sides[1] });
  let answer;
  let costUsd = 0;
  let modelRequests = null;
  for (let call = 1; call <= SCEPTIC_TRIES; call += 1) {
    const result = await tools.runTirion({
      role: 'sceptic', issue: newer, nightId: `${config.nightId}-dup-${older}`, cwd, prompt, schema: DUPLICATE_SCHEMA,
      model: config.scepticModel, providerProfile: config.providerProfile, timeoutSec: config.scepticTimeoutSec,
      maxRequests: config.scepticMaxRequests, costCapUsd: config.costCapUsd, tirionExe: config.tirionExe, signal: ctx?.signal,
    });
    answer = parseDuplicateResult(result);
    costUsd += costOf(result);
    if (Number.isInteger(result?.modelRequests)) modelRequests = (modelRequests ?? 0) + result.modelRequests;
    if (answer.outcome === 'ok' || ctx?.signal?.aborted === true) break;
  }
  return done(answer, costUsd, modelRequests);
}

/**
 * dup_clerk (code): writes the answer into the newer issue's record of this night. Only this step (and the night's own
 * verdict rules, never) sets 'duplicate'.
 *   Every answer adds one entry to the record's runs: { kind: 'duplicate_check', with: older, same: true|false|null, reason,
 *   latest } (same null when the pair was not checked or got no answer; a rerun replaces the entry of the same pair), and
 *   the Sceptic's cost to costUsd (once: a rerun does not add it again).
 *   Same bug → also verdict 'duplicate', reason 'same_bug', duplicateOf = firstOriginal(older, <every mark in
 *   newestRecords({ ledgerRoot, verdict: 'duplicate' })>), so a duplicate always points to the first original; and this
 *   night's records that were marked duplicates of the newer issue are pointed to that original too.
 * @param {{ newer: number, older: number, prove: object, sceptic: object|null }} args
 * @param {ReturnType<typeof createDupDeps>} deps
 * @returns {Promise<{ outcome: 'duplicate'|'different'|'not_checked'|'no_record', duplicateOf: number|null, summary: string }>}
 *   summary: 'duplicate of #<original>', 'different from #<older>', 'not_checked <reason>' or 'no_record'.
 * @throws {TypeError} for a bad pair, or prove missing.
 */
export async function dupClerkStep(args, deps) {
  const { newer, older } = checkPair(args);
  const { prove, sceptic = null } = args;
  if (!isPlainObject(prove)) throw new TypeError('prove must be a dup_prove output');
  const { config, tools, now } = deps;
  const record = await tools.readRecord({ dir: config.ledgerDir, issue: newer });
  if (!record) return { outcome: 'no_record', duplicateOf: null, summary: 'no_record' };
  const asked = prove.outcome === 'both_fail' && isPlainObject(sceptic);
  const answered = asked && sceptic.outcome === 'ok';
  const same = answered ? sceptic.same === true : null;
  const reason = String((asked ? sceptic.reason : prove.reason) ?? 'not_asked');
  const samePair = (run) => run?.kind === 'duplicate_check' && run.with === older;
  const runs = Array.isArray(record.runs) ? record.runs : [];
  const patch = {
    runs: [...runs.filter((run) => !samePair(run)), { kind: 'duplicate_check', with: older, same, reason, latest: prove.latest ?? null }],
    costUsd: (record.costUsd ?? 0) + (asked && !runs.some(samePair) ? costOf(sceptic) : 0),
  };
  if (same !== true) {
    await tools.updateRecord({ dir: config.ledgerDir, issue: newer, patch, now });
    const summary = same === false ? `different from #${older}` : `not_checked ${clip(reason)}`;
    return { outcome: same === false ? 'different' : 'not_checked', duplicateOf: null, summary };
  }
  const marked = await tools.newestRecords({ ledgerRoot: config.ledgerRoot, verdict: 'duplicate' });
  const marks = Object.fromEntries(marked.filter((r) => isPositiveInt(r.duplicateOf) && r.issue !== newer).map((r) => [r.issue, r.duplicateOf]));
  const duplicateOf = firstOriginal(older, marks);
  await tools.updateRecord({ dir: config.ledgerDir, issue: newer, now, patch: { ...patch, verdict: 'duplicate', reason: 'same_bug', duplicateOf } });
  for (const other of await tools.listRecords({ dir: config.ledgerDir })) {
    if (other.verdict === 'duplicate' && other.duplicateOf === newer) {
      await tools.updateRecord({ dir: config.ledgerDir, issue: other.issue, now, patch: { duplicateOf } });
    }
  }
  return { outcome: 'duplicate', duplicateOf, summary: `duplicate of #${duplicateOf}` };
}

const PAIR = { newer: '{{input.newer}}', older: '{{input.older}}' };
const PROVE = '{{nodes.dup_prove.content}}';

const DUP_SPECS = Object.freeze({
  dup_prove: { run: dupProveStep, args: PAIR, annotations: { idempotent: true, readOnly: true, risk: 'low' } },
  dup_sceptic: { run: dupScepticStep, args: { ...PAIR, prove: PROVE }, annotations: { idempotent: true, readOnly: true, risk: 'low' } },
  dup_clerk: {
    run: dupClerkStep, args: { ...PAIR, prove: PROVE, sceptic: '{{nodes.dup_sceptic.content}}' },
    annotations: { idempotent: true, destructive: true, risk: 'low' },
  },
});

/**
 * Builds the workflow of one pair (input { newer, older }): input → dup_prove → dup_sceptic → dup_clerk → final; dup_prove →
 * dup_clerk when the proofs don't both fail today. Step timeouts: dup_prove 300000, dup_sceptic SCEPTIC_TRIES ×
 * scepticTimeoutSec + 60 s, dup_clerk 60000; dup_prove gets two attempts, the others one.
 * @param {object} deps  As createDupDeps.
 * @returns {{ workflow: object }} defineWorkflow's result; workflow.id DUP_WORKFLOW_ID.
 * @throws {TypeError} as createDupDeps.
 */
export function buildDupWorkflow(deps) {
  const dupDeps = createDupDeps(deps);
  const timeouts = { dup_prove: 300_000, dup_sceptic: SCEPTIC_TRIES * dupDeps.config.scepticTimeoutSec * 1000 + 60_000, dup_clerk: 60_000 };
  const steps = DUP_STEP_IDS.map((id) => toolStep(id, {
    name: `nightshift_${id}`, description: id, inputSchema: { type: 'object', additionalProperties: true },
    annotations: { ...DUP_SPECS[id].annotations }, execute: (args, ctx) => DUP_SPECS[id].run(args, dupDeps, ctx),
  }, {
    label: id, description: id, arguments: DUP_SPECS[id].args, retry: { maxAttempts: id === 'dup_prove' ? 2 : 1, backoffMs: 10_000 },
    config: { timeout: timeouts[id] },
  }));
  return defineWorkflow({
    id: DUP_WORKFLOW_ID, name: 'NightShift duplicate check', description: 'Decides whether two still-broken dayjs issues are one bug.',
    steps: [inputStep(), ...steps, outputStep('final', { inputFrom: 'nodes.dup_clerk.content' })],
    edges: [
      workflowEdge('input', 'dup_prove'),
      workflowEdge('dup_prove', 'dup_sceptic', { condition: { path: 'output.content.outcome', equals: 'both_fail' }, label: 'both fail today' }),
      workflowEdge('dup_prove', 'dup_clerk', { kind: 'fallback', label: 'not checked' }),
      workflowEdge('dup_sceptic', 'dup_clerk'),
      workflowEdge('dup_clerk', 'final'),
    ],
  });
}

/** What duplicatePairs compares, for one record; unread: GitHub gave no links. */
async function pairItem(record, { config, tools, now }) {
  const github = { number: record.issue, token: config.token, fetch: config.fetch, cacheDir: config.cacheDir, now };
  let source;
  try {
    source = await readFile(path.join(config.root, record.proofFile), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  let text = String(record.title ?? '');
  let linked = null;
  try {
    const found = await tools.fetchIssue(github);
    text = `${found.issue?.title ?? text}\n${found.issue?.body ?? ''}`;
    linked = await tools.fetchLinks(github);
  } catch {
    // GitHub could not be read: the issue is compared without links, and counted as unread.
  }
  const unread = linked === null || (linked.outcome === 'rate_limited' && linked.fetchedAt === null);
  const all = [...new Set([...(linked?.links ?? []), ...mentionsIn(text)])].filter((n) => n !== record.issue);
  return { item: { issue: record.issue, links: all, ...proofLiterals(source), namesParseFormat: /customparseformat/i.test(text) }, unread };
}

/**
 * The duplicate check, a morning pass (`npm run duplicates -- --night-id <id>`; morning_pass.js's rules apply, pass 'dup').
 *   Code proposes the pairs: duplicatePairs with newer = this night's records with verdict 'still_broken' and a proofFile, and
 *   older = the newest 'still_broken' record of every issue from any night (newestRecords), or its newest 'duplicate' one when it
 *   has no 'still_broken' one (so a restarted pass proposes the same originals), with a proofFile. Links are
 *   fetchLinks plus the issues its own text mentions; when GitHub can't be read an issue has none, and the start line says how
 *   many. A record whose proof file is missing is left out. Each pair runs on thread `dup-<newer>-<older>`; once the newer
 *   issue is a duplicate, its other pairs are skipped ('already a duplicate of #<n>').
 *   Start line: 'pairs <newer>-<older>,... (<linked> linked); <n> issues without readable links; budget $<4 decimals>', with
 *   'pairs none' when there are none.
 * @param {object} input
 * @param {string} input.nightId  At most MAX_DUP_NIGHT_ID characters.
 * @param {object} input.config  As createDupDeps's config (root absolute).
 * @param {number} input.budgetUsd  > 0.  @param {string} input.auditKey
 * @param {() => number} [input.now=Date.now]  @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.deps]  Replacements: tools (REAL_DUP_TOOLS) and runMorningPass's deps.
 * @returns {Promise<{ exitCode: 0|1|2, reason: string, pairs: Array<{ newer: number, older: number, linked: boolean, shared: string[] }>,
 *   duplicates: Record<string, number>, costUsd: number }>}  duplicates: this night's records with verdict 'duplicate' after the
 *   pass, issue → original ({} when the lock was held). Prints 'duplicates <nightId> stopped (<reason>): <n> pairs, <d>
 *   duplicates' at the end.
 * @throws {TypeError} for bad input (as createDupDeps; budgetUsd).
 */
export async function runDuplicates(input) {
  const { nightId, config, budgetUsd, auditKey, now = Date.now, print = console.log } = input ?? {};
  if (typeof budgetUsd !== 'number' || !Number.isFinite(budgetUsd) || budgetUsd <= 0) throw new TypeError('budgetUsd must be a positive finite number');
  const { tools, ...passDeps } = input.deps ?? {};
  const stepDeps = { config: { ...config, nightId }, now, ...(tools ? { tools } : {}) };
  const dupDeps = createDupDeps(stepDeps);
  const workflow = buildDupWorkflow(stepDeps);
  const { ledgerDir, ledgerRoot, root } = dupDeps.config;
  const hasProof = (r) => typeof r.proofFile === 'string';
  const tonight = (await dupDeps.tools.listRecords({ dir: ledgerDir })).filter((r) => r.verdict === 'still_broken' && hasProof(r));
  const originals = new Map();
  for (const verdict of ['duplicate', 'still_broken']) {
    for (const r of await dupDeps.tools.newestRecords({ ledgerRoot, verdict })) if (hasProof(r)) originals.set(r.issue, r);
  }
  const anyNight = [...originals.values()];
  const compare = async (records) => {
    const items = [];
    for (const record of records) items.push(await pairItem(record, dupDeps));
    return items.filter((i) => i !== null);
  };
  const newer = await compare(tonight);
  const older = newer.length === 0 ? [] : await compare(anyNight);
  const pairs = duplicatePairs({ newer: newer.map((i) => i.item), older: older.map((i) => i.item) });
  const unread = new Set([...newer, ...older].filter((i) => i.unread).map((i) => i.item.issue)).size;
  const names = pairs.map((p) => `${p.newer}-${p.older}`).join(',') || 'none';
  const result = await runMorningPass({
    nightId, pass: 'dup', root, auditKey, workflow, budgetUsd, noun: 'pairs', now, print, deps: passDeps,
    items: pairs.map((p) => ({ threadId: `dup-${p.newer}-${p.older}`, issue: p.newer, input: { newer: p.newer, older: p.older } })),
    startLine: `pairs ${names} (${pairs.filter((p) => p.linked).length} linked); ${unread} issues without readable links; budget $${budgetUsd.toFixed(4)}`,
    skip: async ({ issue }) => {
      const record = await dupDeps.tools.readRecord({ dir: ledgerDir, issue });
      return record?.verdict === 'duplicate' ? `already a duplicate of #${record.duplicateOf}` : null;
    },
  });
  const duplicates = {};
  if (result.reason !== 'night_already_running') {
    for (const r of await dupDeps.tools.listRecords({ dir: ledgerDir })) if (r.verdict === 'duplicate') duplicates[r.issue] = r.duplicateOf;
    print(`duplicates ${nightId} stopped (${result.reason}): ${pairs.length} pairs, ${Object.keys(duplicates).length} duplicates`);
  }
  return { exitCode: result.exitCode, reason: result.reason, pairs, duplicates, costUsd: result.costUsd };
}
