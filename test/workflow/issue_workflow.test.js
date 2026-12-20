// Black-box tests of src/workflow/issue_workflow.js, written from its JSDoc contract only (tests by subagent).
// The real Omega engine and SQLite run store run here; every tool is a fake or a pure real tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  ISSUE_WORKFLOW_ID, STEP_SPECS, threadIdFor, stepTimeouts, drainHeadroomMs, buildIssueWorkflow, issueWorkflowMermaid,
  issueWorkflowCeiling,
} from '../../src/workflow/issue_workflow.js';
import { STEP_IDS } from '../../src/workflow/steps.js';
import { readRecord } from '../../src/tools/ledger.js';
import { describeRetryReason } from '../../src/agents/reproducer.js';
import { LATEST, NIGHT_ID, baseConfig, featureIssue, makeTools, openRunner, tempRoot } from '../fixtures/workflow/fakes.js';

const run = promisify(execFile);
const CRASH_CHILD = fileURLToPath(new URL('../fixtures/workflow/crash_child.js', import.meta.url));

async function setup(t, scenario = {}) {
  const root = await tempRoot(t);
  const dbFile = path.join(root, 'runs', 'state', 'workflow.sqlite');
  const runner = await openRunner(t, dbFile);
  const fake = makeTools(scenario);
  const record = (issue = 929) => readRecord({ dir: path.join(root, 'runs', 'ledger'), issue });
  return { root, dbFile, runner, record, ...fake };
}

/** Collects every finished tool step's output content, in order. */
function collector() {
  const finished = [];
  const onEvent = (event) => {
    if (event.kind === 'workflow.step.finished' && event.nodeKind === 'tool') {
      finished.push({ step: event.nodeId, content: event.step?.output?.content });
    }
  };
  return { finished, onEvent, of: (step) => finished.filter((f) => f.step === step).map((f) => f.content) };
}

// ---------------------------------------------------------------------------
// pure parts
// ---------------------------------------------------------------------------

test('ids', () => {
  assert.equal(ISSUE_WORKFLOW_ID, 'nightshift-issue');
  assert.equal(threadIdFor(929), 'issue-929');
});

test('STEP_SPECS: one row per role, idempotent, no high risk, destructive steps marked', () => {
  assert.deepEqual(Object.keys(STEP_SPECS), [...STEP_IDS]);
  for (const id of STEP_IDS) {
    const spec = STEP_SPECS[id];
    assert.equal(typeof spec.label, 'string');
    assert.equal(typeof spec.description, 'string');
    assert.ok(spec.retry && Number.isInteger(spec.retry.maxAttempts) && spec.retry.maxAttempts >= 1, id);
    assert.equal(spec.annotations.idempotent, true, id);
    assert.notEqual(spec.annotations.risk, 'high', id);
  }
  // The Reproducer resets a worktree; the Clerk overwrites a ledger record.
  assert.equal(STEP_SPECS.reproducer.annotations.destructive, true);
  assert.equal(STEP_SPECS.clerk.annotations.destructive, true);
  assert.ok(STEP_SPECS.reproducer.annotations.risk);
  assert.ok(STEP_SPECS.clerk.annotations.risk);
});

test('stepTimeouts: defaults and formula', () => {
  assert.deepEqual(stepTimeouts(), {
    scout: 120000, reproducer: 990000, check_test: 600000, examiner: 900000, sceptic: 360000, judge: 30000, clerk: 60000,
  });
  assert.equal(stepTimeouts({ reproducerTimeoutSec: 900, scepticTimeoutSec: 300 }).reproducer, 990000);
  const t = stepTimeouts({ reproducerTimeoutSec: 60, scepticTimeoutSec: 10 });
  assert.equal(t.reproducer, 150000);
  assert.equal(t.sceptic, 70000);
  assert.equal(stepTimeouts().judge, 30000);
});

test('stepTimeouts: a given timeout that is not a positive integer is a TypeError', () => {
  for (const bad of [0, -1, 1.5, '900', NaN]) {
    assert.throws(() => stepTimeouts({ reproducerTimeoutSec: bad }), TypeError);
    assert.throws(() => stepTimeouts({ scepticTimeoutSec: bad }), TypeError);
  }
});

test('drainHeadroomMs: the Reproducer dominates (contract example)', () => {
  assert.equal(drainHeadroomMs({ reproducerTimeoutSec: 900, scepticTimeoutSec: 300 }), 1985000);
  assert.equal(drainHeadroomMs(), 1985000);
  let max = 0;
  const timeouts = stepTimeouts({ reproducerTimeoutSec: 60, scepticTimeoutSec: 30 });
  for (const id of STEP_IDS) {
    const { maxAttempts, backoffMs = 0 } = STEP_SPECS[id].retry;
    max = Math.max(max, timeouts[id] * maxAttempts + backoffMs * (maxAttempts - 1));
  }
  assert.equal(drainHeadroomMs({ reproducerTimeoutSec: 60, scepticTimeoutSec: 30 }), max);
});

test('issueWorkflowMermaid: a flowchart naming every step', () => {
  const text = issueWorkflowMermaid();
  assert.ok(text.startsWith('flowchart'));
  for (const label of ['Scout', 'Reproducer', 'check_test', 'Examiner', 'Sceptic', 'Judge', 'Clerk']) {
    assert.ok(text.includes(label), `missing ${label}`);
  }
  for (const id of STEP_IDS) assert.ok(text.includes(id), `missing node ${id}`);
});

test('issueWorkflowCeiling: loop body at most 2 runs, the rest 1, far below 64', () => {
  const { nodeRuns, maxStepRuns } = issueWorkflowCeiling();
  for (const id of ['reproducer', 'check_test', 'examiner', 'sceptic', 'judge']) assert.equal(nodeRuns[id], 2, id);
  for (const id of ['scout', 'clerk']) assert.equal(nodeRuns[id], 1, id);
  assert.equal(maxStepRuns, 14);
  assert.ok(maxStepRuns < 64);
});

test('buildIssueWorkflow: returns the workflow and its tools', async (t) => {
  const root = await tempRoot(t);
  const built = buildIssueWorkflow({ config: baseConfig(root) });
  assert.equal(built.workflow.id, ISSUE_WORKFLOW_ID);
  assert.ok(Array.isArray(built.agents));
  assert.ok(Array.isArray(built.tools));
  const names = built.tools.map((tool) => tool.name ?? tool.definition?.name ?? tool.spec?.name);
  for (const id of STEP_IDS) assert.ok(names.includes(`nightshift_${id}`), `tool nightshift_${id} in ${names}`);
});

test('buildIssueWorkflow: misconfiguration is a TypeError', async (t) => {
  const root = await tempRoot(t);
  const config = baseConfig(root);
  assert.throws(() => buildIssueWorkflow({ config: { ...config, scepticModel: config.reproducerModel } }),
    { name: 'TypeError', message: 'reproducerModel and scepticModel must differ' });
  assert.throws(() => buildIssueWorkflow({ config: { ...config, tirionExe: 'tirion.exe' } }), TypeError);
  assert.throws(() => buildIssueWorkflow({ config, tools: { runTirion: 5 } }), TypeError);
  assert.throws(() => buildIssueWorkflow({ config: { ...config, nightId: 'a/b' } }), { name: 'TypeError', message: 'invalid nightId: a/b' });
  const { nightId, ...withoutNight } = config;
  assert.ok(nightId);
  assert.throws(() => buildIssueWorkflow({ config: withoutNight }), TypeError);
});

// ---------------------------------------------------------------------------
// whole runs with fakes
// ---------------------------------------------------------------------------

test('a clean still_broken run: every step once, the Sceptic asked, recorded with its proof', async (t) => {
  const env = await setup(t);
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), [...STEP_IDS]);
  assert.equal(env.count('runTirion:reproducer'), 1);
  assert.equal(env.count('runTirion:sceptic'), 1);
  assert.deepEqual(env.calls.runTirion.map((call) => call.nightId), [NIGHT_ID, NIGHT_ID], 'every Tirion call carries the night');
  const record = await env.record();
  assert.equal(record.verdict, 'still_broken');
  assert.equal(record.reason, 'fails_today');
  assert.equal(record.proofFile, 'proofs/929.test.cjs');
  assert.ok(existsSync(path.join(env.root, 'proofs', '929.test.cjs')));
  assert.ok(Math.abs(record.costUsd - 0.25) < 1e-9);
  const state = await env.runner.state();
  assert.equal(state.status, 'succeeded');
});

test('already fixed: the fix version reaches the record', async (t) => {
  const env = await setup(t, { fixedIn: '1.10.5' });
  const output = await env.runner.run({ root: env.root, tools: env.tools });
  assert.equal(output.status, 'succeeded');
  const record = await env.record();
  assert.equal(record.verdict, 'already_fixed');
  assert.equal(record.versions.fix, '1.10.5');
  assert.equal(record.versions.latest, LATEST);
});

test('a dropped issue goes from the Scout straight to the Clerk', async (t) => {
  const env = await setup(t, { issues: { 1: featureIssue(1) } });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, issue: 1, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), ['scout', 'clerk']);
  assert.equal(env.count('prepareWorktree'), 0);
  assert.equal(env.count('runTirion'), 0);
  const record = await env.record(1);
  assert.equal(record.verdict, null);
  assert.equal(record.reason, 'not_checked:dropped:feature_request');
});

test('a weak test then a good one: one retry, the reason passed to attempt 2, the Sceptic sees only the good one', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step),
    ['scout', 'reproducer', 'check_test', 'judge', 'reproducer', 'check_test', 'examiner', 'sceptic', 'judge', 'clerk']);
  assert.equal(env.count('runTirion:reproducer'), 2);
  assert.equal(env.count('runTirion:sceptic'), 1);
  const [judge1, judge2] = c.of('judge');
  assert.equal(judge1.retry, true);
  assert.equal(judge1.reason, 'weak_test:expected_not_in_issue,no_expected_from_issue');
  assert.equal(judge2.final, true);
  const [, rep2] = c.of('reproducer');
  assert.equal(rep2.attempt, 2);
  assert.equal(rep2.retryReason, judge1.reason);
  assert.ok(env.calls['runTirion:reproducer'][1].prompt.includes(describeRetryReason(judge1.reason)));
  assert.equal(env.count('resetWorktree'), 1, 'the reused worktree is reset before attempt 2');
  const record = await env.record();
  assert.equal(record.verdict, 'still_broken');
  const attempts = record.runs.filter((r) => r.kind === 'attempt');
  assert.deepEqual(attempts.map((a) => a.attempt), [1, 2]);
  assert.ok(Math.abs(record.costUsd - 0.45) < 1e-9, String(record.costUsd));
});

test('veto then veto → could_not_reproduce', async (t) => {
  const env = await setup(t, {
    sceptic: [{ veto: true, reason: 'Made up.' }, { veto: true, reason: 'Expected value is made up.' }],
  });
  const output = await env.runner.run({ root: env.root, tools: env.tools });
  assert.equal(output.status, 'succeeded');
  assert.equal(env.count('runTirion:reproducer'), 2);
  assert.equal(env.count('runTirion:sceptic'), 2);
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.reason, 'sceptic_veto:Expected value is made up.');
});

test('at most 2 passes: Tirion timing out every time ends unsettled after attempt 2', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'timeout' }, { kind: 'timeout' }, { kind: 'timeout' }] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), ['scout', 'reproducer', 'judge', 'reproducer', 'judge', 'clerk']);
  assert.equal(env.count('runTirion:reproducer'), 2);
  assert.equal(env.count('runRepro'), 0, 'no proof → check_test never runs');
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.reason, 'no_proof:exit_143');
});

// ---------------------------------------------------------------------------
// restart safety
// ---------------------------------------------------------------------------

test('a run killed mid-step shows running with the next step, and the resumed run reruns no finished step', async (t) => {
  const env = await setup(t);
  // The child runs the same workflow on the same SQLite file and exits inside the Reproducer step.
  const child = await run(process.execPath, [CRASH_CHILD, env.root, env.dbFile, '929'], { timeout: 120000, windowsHide: true })
    .then(() => ({ code: 0 }), (error) => error);
  assert.equal(child.code, 7, `child exit ${child.code}: ${child.stderr ?? ''}`);

  const runner = await openRunner(t, env.dbFile);
  const state = await runner.state();
  assert.ok(state, 'a saved run exists');
  assert.equal(state.status, 'running');
  assert.ok(state.nextNodeIds.includes('reproducer'), `next: ${state.nextNodeIds}`);

  const output = await runner.run({ root: env.root, tools: env.tools });
  assert.equal(output.status, 'succeeded');
  assert.equal(env.count('fetchIssue'), 0, 'the Scout finished before the kill and is not rerun');
  assert.equal(env.count('npmVersions'), 0);
  assert.equal(env.count('runTirion:reproducer'), 1);
  assert.equal(env.count('resetWorktree'), 1, 'the worktree the killed attempt left is reset');
  assert.equal((await env.record()).verdict, 'still_broken');
});

test('a drained run waits at a step boundary and resumes without rerunning finished steps', async (t) => {
  const controller = new AbortController();
  const env = await setup(t, {
    reproducer: [{ kind: 'good', before: () => controller.abort() }],
  });
  const first = await env.runner.run({ root: env.root, tools: env.tools, drain: controller.signal });
  assert.equal(first.status, 'waiting');
  const state = await env.runner.state();
  assert.ok(['waiting', 'running'].includes(state.status), state.status);
  assert.ok(state.nextNodeIds.includes('check_test'), `next: ${state.nextNodeIds}`);
  assert.equal(env.count('runRepro'), 0);

  const second = await env.runner.run({ root: env.root, tools: env.tools });
  assert.equal(second.status, 'succeeded');
  assert.equal(env.count('fetchIssue'), 1);
  assert.equal(env.count('runTirion:reproducer'), 1);
  assert.equal((await env.record()).verdict, 'still_broken');
});

test('a step that throws is retried (STEP_SPECS retry) and the run still succeeds', async (t) => {
  let fail = 1;
  const env = await setup(t, {
    writeRecordThrow: () => (fail-- > 0 ? new Error('disk busy') : null),
  });
  const events = [];
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: (e) => { events.push(e); } });
  assert.equal(output.status, 'succeeded');
  assert.equal(env.count('writeRecord'), 2);
  assert.ok(events.some((e) => e.kind === 'workflow.step.retrying' && e.nodeId === 'clerk'));
});
