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
import { mistakenReportReason, readRecord } from '../../src/tools/ledger.js';
import { compareVersions } from '../../src/tools/versions.js';
import { describeRetryReason } from '../../src/agents/reproducer.js';
import {
  LATEST, REPORTED, NIGHT_ID, WEAK_EXPECTED, bugIssue, GATE_CONFIG, HEAD_SHA, baseConfig, featureIssue, makeTools, openRunner, tempRoot,
} from '../fixtures/workflow/fakes.js';

const run = promisify(execFile);
const CRASH_CHILD = fileURLToPath(new URL('../fixtures/workflow/crash_child.js', import.meta.url));

async function setup(t, scenario = {}) {
  const root = await tempRoot(t);
  const dbFile = path.join(root, 'runs', 'state', 'workflow.sqlite');
  const runner = await openRunner(t, dbFile);
  const fake = makeTools(scenario);
  const record = (issue = 929) => readRecord({ dir: path.join(root, 'runs', 'ledger', NIGHT_ID), issue });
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
  // open_pr force-moves its own fork branch; publish merges or closes a PR.
  for (const id of ['open_pr', 'publish']) {
    assert.equal(STEP_SPECS[id].annotations.destructive, true, id);
    assert.ok(STEP_SPECS[id].annotations.risk, id);
  }
});

test('STEP_SPECS: the ten steps in flow order', () => {
  assert.deepEqual(Object.keys(STEP_SPECS), [
    'scout', 'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk',
  ]);
});

test('STEP_SPECS: publish runs again after a failed GitHub reply', () => {
  assert.equal(STEP_SPECS.publish.retry.maxAttempts, 2);
  assert.equal(STEP_SPECS.publish.retry.backoffMs, 10000);
});

test('stepTimeouts: defaults and formula', () => {
  assert.deepEqual(stepTimeouts(), {
    scout: 120000, reproducer: 990000, check_test: 600000, open_pr: 600000, sonar_gate: 540000, examiner: 900000,
    sceptic: 660000, judge: 30000, publish: 720000, clerk: 60000,
  });
  assert.equal(Object.keys(stepTimeouts()).length, 10);
  assert.equal(stepTimeouts({ reproducerTimeoutSec: 900, scepticTimeoutSec: 300 }).reproducer, 990000);
  const t = stepTimeouts({ reproducerTimeoutSec: 60, scepticTimeoutSec: 10 });
  assert.equal(t.reproducer, 150000);
  assert.equal(t.sceptic, 80000, 'two calls of 10 s and the headroom');
  assert.equal(stepTimeouts().judge, 30000);
});

test('stepTimeouts: the gate and merge waits add their headroom', () => {
  const t = stepTimeouts({ gateTimeoutMs: 5000, mergeTimeoutMs: 7000 });
  assert.equal(t.sonar_gate, 65000);
  assert.equal(t.publish, 127000);
  assert.equal(t.open_pr, 600000);
  assert.equal(t.examiner, 900000);
});

test('stepTimeouts: a gate or merge wait that is not a positive integer is a TypeError', () => {
  for (const bad of [0, -1, 1.5, '900', NaN]) {
    assert.throws(() => stepTimeouts({ gateTimeoutMs: bad }), TypeError, `gate ${bad}`);
    assert.throws(() => stepTimeouts({ mergeTimeoutMs: bad }), TypeError, `merge ${bad}`);
  }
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
  for (const label of ['Scout', 'Reproducer', 'check_test', 'open_pr', 'sonar_gate', 'Examiner', 'Sceptic', 'Judge', 'publish', 'Clerk']) {
    assert.ok(text.includes(label), `missing ${label}`);
  }
  for (const id of STEP_IDS) assert.ok(text.includes(id), `missing node ${id}`);
});

test('issueWorkflowCeiling: loop body at most 2 runs, the rest 1, far below 64', () => {
  const { nodeRuns, maxStepRuns } = issueWorkflowCeiling();
  for (const id of ['reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge']) assert.equal(nodeRuns[id], 2, id);
  for (const id of ['input', 'scout', 'publish', 'clerk', 'final']) assert.equal(nodeRuns[id], 1, id);
  assert.equal(maxStepRuns, 19);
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
  assert.equal(record.proofFile, 'runs/proofs/night-2026-12-20/929.test.cjs');
  assert.ok(existsSync(path.join(env.root, 'runs', 'proofs', 'night-2026-12-20', '929.test.cjs')));
  assert.ok(!existsSync(path.join(env.root, 'proofs')), 'the committed proofs folder is never touched');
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
    ['scout', 'reproducer', 'check_test', 'judge', 'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk']);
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

test('a test that crashes, then a good one: the second Reproducer prompt holds the error message', async (t) => {
  const message = 'dayjs(...).utc(...).toObject is not a function';
  const env = await setup(t, { reproducer: [{ kind: 'crash' }, { kind: 'good' }], crashMessage: message });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  const [judge1, judge2] = c.of('judge');
  assert.equal(judge1.retry, true);
  assert.match(judge1.reason, /^weak_test:crashed_latest:/);
  assert.deepEqual(judge1.crashErrors, [message]);
  assert.deepEqual(judge2.crashErrors, []);
  const [first, second, ...rest] = env.calls['runTirion:reproducer'].map((call) => call.prompt);
  assert.equal(rest.length, 0);
  assert.ok(!first.includes('Crash error:'));
  const block = second.slice(second.indexOf('<retry_reason>\n'), second.indexOf('\n</retry_reason>'));
  assert.ok(block.endsWith(`\nCrash error: ${message}`), block);
  assert.ok(second.includes('- Your last test crashed.'));
  assert.equal((await env.record()).verdict, 'still_broken');
});

test('the Sceptic\'s mistakenReport flag reaches the ledger record; the verdict stays still_broken', async (t) => {
  const reason = 'Faithful, but true is the correct result.';
  const env = await setup(t, { sceptic: [{ mistakenReport: true, veto: false, reason }] });
  const output = await env.runner.run({ root: env.root, tools: env.tools });
  assert.equal(output.status, 'succeeded');
  assert.equal(env.count('runTirion:reproducer'), 1, 'the flag is no reason to retry');
  const record = await env.record();
  assert.equal(record.verdict, 'still_broken');
  assert.equal(record.reason, 'fails_today');
  const attempts = record.runs.filter((r) => r.kind === 'attempt');
  assert.deepEqual(attempts.map((a) => a.sceptic), [{ skipped: false, mistakenReport: true, veto: false, reason }]);
  assert.equal(mistakenReportReason(record), reason);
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

test('a Sceptic that fails twice on pass 1 ends the issue: no second Reproducer call, sceptic_failed', async (t) => {
  const timeout = { outcome: 'timeout', reason: 'exit_143' };
  const env = await setup(t, { sceptic: [timeout, timeout] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), [...STEP_IDS]);
  assert.equal(env.count('runTirion:reproducer'), 1);
  assert.equal(env.count('runTirion:sceptic'), 2);
  assert.equal(c.of('sceptic')[0].outcome, 'timeout');
  assert.equal(c.of('judge')[0].retry, false);
  assert.equal(c.of('publish')[0].outcome, 'closed', 'an unreviewed test leaves no open PR');
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.reason, 'sceptic_failed');
  assert.ok(Math.abs(record.costUsd - 0.3) < 1e-9, String(record.costUsd));
});

test('a Sceptic that fails once and then answers gives the verdict', async (t) => {
  const env = await setup(t, { sceptic: [{ outcome: 'failed', reason: 'boom' }, { veto: false, reason: 'Faithful.' }] });
  const output = await env.runner.run({ root: env.root, tools: env.tools });
  assert.equal(output.status, 'succeeded');
  assert.equal(env.count('runTirion:sceptic'), 2);
  assert.equal((await env.record()).verdict, 'still_broken');
});

test('a test with one value not in the issue goes on, and the Sceptic\'s prompt lists that value', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'mixed' }] });
  const c = collector();
  await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.deepEqual(c.of('check_test')[0].notFound, [WEAK_EXPECTED]);
  assert.deepEqual(env.calls.buildScepticPrompt[0].notInIssue, [WEAK_EXPECTED]);
  assert.ok(env.calls['runTirion:sceptic'][0].prompt.includes(`<values_not_in_issue>\n"${WEAK_EXPECTED}"\n`));
  assert.equal((await env.record()).verdict, 'still_broken');
});

test('a test without customParseFormat is sent back with the plugin to load', async (t) => {
  let checks = 0;
  const env = await setup(t, {
    checkFormatPlugin: () => (++checks === 1 ? { ok: false, reasons: ['missing_plugin:customParseFormat'] } : null),
  });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.equal(c.of('judge')[0].reason, 'weak_test:missing_plugin:customParseFormat');
  assert.equal(c.of('judge')[0].retry, true);
  assert.ok(env.calls['runTirion:reproducer'][1].prompt.includes("dayjs.extend(require('dayjs/plugin/customParseFormat'))"));
  assert.equal((await env.record()).verdict, 'still_broken');
});

test('at most 2 passes: Tirion timing out every time ends unsettled after attempt 2', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'timeout' }, { kind: 'timeout' }, { kind: 'timeout' }] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), ['scout', 'reproducer', 'judge', 'reproducer', 'judge', 'publish', 'clerk']);
  assert.equal(env.count('runTirion:reproducer'), 2);
  assert.equal(env.count('runRepro'), 0, 'no proof → check_test never runs');
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.reason, 'no_proof:exit_143');
});

test('a bug that shows only in an issue-named zone: the Examiner, every fix probe and the record use that zone', async (t) => {
  const zoned = { ...bugIssue(929), body: `${bugIssue(929).body}\ndayjs.tz('2020-03-08', 'America/New_York')` };
  const env = await setup(t, {
    issues: { 929: zoned },
    outcomeFor: (version, tz) => {
      if (tz === 'UTC') return 'failed_assertion';
      return compareVersions(version, '1.10.5') >= 0 ? 'passed' : 'failed_assertion';
    },
  });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  const [scout] = c.of('scout');
  assert.deepEqual(scout.zones, ['America/New_York', 'UTC']);
  const [exam] = c.of('examiner');
  assert.equal(exam.tz, 'America/New_York');
  assert.equal(exam.fixVersion, '1.10.5');
  const probes = env.calls.runRepro.filter((call) => call.expectedVersion !== REPORTED && call.expectedVersion !== LATEST);
  assert.ok(probes.length > 0, 'the fix search ran probes');
  assert.ok(probes.every((call) => call.tz === 'America/New_York'), probes.map((call) => call.tz).join(','));
  assert.ok(env.count('findFixVersion') >= 1);
  const record = await env.record();
  assert.equal(record.tz, 'America/New_York');
  assert.equal(record.verdict, 'already_fixed');
  assert.equal(record.versions.fix, '1.10.5');
  assert.equal(record.nightId, NIGHT_ID);
});

test('an issue that writes UTC +3 has its proof run in Etc/GMT-3, and a bug that shows only there is still_broken', async (t) => {
  const zoned = { ...bugIssue(929), body: `${bugIssue(929).body}\nTime zone: UTC +3` };
  const env = await setup(t, {
    issues: { 929: zoned },
    outcomeFor: (version, tz) => (tz === 'Etc/GMT-3' ? 'failed_assertion' : 'passed'),
  });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.of('scout')[0].zones, ['Etc/GMT-3', 'UTC']);
  assert.deepEqual(c.of('check_test')[0].latestRuns.map((r) => [r.zone, r.outcome]), [['Etc/GMT-3', 'failed_assertion'], ['UTC', 'passed']]);
  for (const version of [REPORTED, LATEST]) {
    assert.ok(env.calls.runRepro.some((call) => call.expectedVersion === version && call.tz === 'Etc/GMT-3'), version);
  }
  assert.equal(c.of('examiner')[0].tz, 'Etc/GMT-3');
  const [scepticInput] = env.calls.buildScepticPrompt;
  assert.deepEqual(scepticInput.zones, ['Etc/GMT-3', 'UTC']);
  assert.equal(scepticInput.verdictZone, 'Etc/GMT-3');
  const record = await env.record();
  assert.equal(record.verdict, 'still_broken');
  assert.equal(record.tz, 'Etc/GMT-3');
});

test('both record kinds carry the night id (dropped and recorded)', async (t) => {
  const env = await setup(t, { issues: { 1: featureIssue(1) } });
  await env.runner.run({ root: env.root, tools: env.tools, issue: 1 });
  assert.equal((await env.record(1)).nightId, NIGHT_ID);
  const env2 = await setup(t);
  await env2.runner.run({ root: env2.root, tools: env2.tools });
  assert.equal((await env2.record()).nightId, NIGHT_ID);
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

// ---------------------------------------------------------------------------
// the gate: open_pr → sonar_gate → … → publish
// ---------------------------------------------------------------------------

const GATE_STEPS = ['scout', 'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk'];

test('gate off (the default): open_pr, sonar_gate and publish run as skipped and the record says so', async (t) => {
  const env = await setup(t);
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), GATE_STEPS);
  assert.equal(c.of('open_pr')[0].outcome, 'skipped');
  assert.equal(c.of('open_pr')[0].ready, true);
  assert.equal(c.of('sonar_gate')[0].outcome, 'skipped');
  assert.equal(c.of('sonar_gate')[0].ok, true);
  assert.equal(c.of('publish')[0].outcome, 'none');
  assert.equal(c.of('publish')[0].reason, 'gate_off');
  for (const name of ['toForkTest', 'openPr', 'sonarGate', 'mergeRegressionPr', 'closePr', 'sonarCoverage']) {
    assert.equal(env.count(name), 0, name);
  }
  assert.deepEqual((await env.record()).gate, { mode: 'skipped' });
});

test('gate on, still broken: the test PR is opened, passed by SonarQube and left open', async (t) => {
  const env = await setup(t);
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), GATE_STEPS);
  const [pr] = c.of('open_pr');
  assert.equal(pr.ready, true);
  assert.equal(pr.outcome, 'opened');
  assert.equal(pr.number, 14);
  const [gate] = c.of('sonar_gate');
  assert.equal(gate.ok, true);
  assert.equal(gate.outcome, 'passed');
  assert.equal(env.calls.sonarGate[0].pullRequest, 14);
  assert.equal(env.calls.sonarGate[0].headSha, HEAD_SHA);
  assert.equal(c.of('publish')[0].outcome, 'left_open');
  assert.equal(env.count('mergeRegressionPr'), 0);
  assert.equal(env.count('closePr'), 0);
  const record = await env.record();
  assert.equal(record.verdict, 'still_broken');
  assert.equal(record.gate.mode, 'sonar');
  assert.equal(record.gate.testPr.number, 14);
  assert.equal(record.gate.testPr.headSha, HEAD_SHA);
  assert.equal(record.gate.sonar.outcome, 'passed');
  assert.equal(record.gate.publish, 'left_open');
});

test('gate on, already fixed: the passed regression test is merged and its coverage read', async (t) => {
  const env = await setup(t, { fixedIn: '1.10.5' });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.equal(c.of('publish')[0].outcome, 'merged');
  assert.equal(env.count('mergeRegressionPr'), 1);
  assert.equal(env.count('sonarCoverage'), 1);
  assert.equal(env.count('closePr'), 0);
  const record = await env.record();
  assert.equal(record.verdict, 'already_fixed');
  assert.equal(record.gate.publish, 'merged');
  assert.deepEqual(record.gate.merge, { outcome: 'merged', reason: null });
  assert.deepEqual(record.gate.coverage, { before: 99.1, after: 99.3, change: 0.2 });
});

test('gate on: SonarQube rejects the first test → the findings go to attempt 2, which passes', async (t) => {
  const env = await setup(t, { gate: [{ outcome: 'failed' }, { outcome: 'passed' }] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), [
    'scout', 'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'judge',
    'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk',
  ]);
  assert.equal(env.count('runTirion:sceptic'), 1, 'the Sceptic never sees a test SonarQube rejected');
  const [judge1, judge2] = c.of('judge');
  assert.equal(judge1.retry, true);
  assert.equal(judge1.reason, 'sonar_rejected:new_issues');
  assert.equal(judge1.sonarFindings[0].rule, 'javascript:S2699');
  assert.equal(judge2.final, true);
  assert.equal(judge2.verdict, 'still_broken');
  assert.deepEqual(env.calls.buildReproducerPrompt[1].sonarFindings, judge1.sonarFindings);
  assert.equal(env.calls.buildReproducerPrompt[1].retryReason, 'sonar_rejected:new_issues');
  const record = await env.record();
  assert.equal(record.verdict, 'still_broken');
  assert.ok(record.runs.some((r) => r.kind === 'gate' && r.outcome === 'failed'));
  assert.ok(record.runs.some((r) => r.kind === 'gate' && r.outcome === 'passed'));
});

test('gate on: the fork\'s ESLint rejects the first test → no gate, its findings go to attempt 2, which passes', async (t) => {
  let lints = 0;
  const errors = [{ rule: 'no-unused-vars', line: 4, column: 7, message: "'x' is assigned a value but never used." }];
  const env = await setup(t, {
    lintForkTest: (input) => (++lints === 1
      ? { ok: false, text: input.text, fixed: false, errors }
      : { ok: true, text: input.text, fixed: false, errors: [] }),
  });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), [
    'scout', 'reproducer', 'check_test', 'open_pr', 'judge',
    'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk',
  ]);
  const [pr1, pr2] = c.of('open_pr');
  assert.equal(pr1.outcome, 'lint_failed');
  assert.equal(pr1.ready, false);
  assert.equal(pr2.outcome, 'opened');
  assert.equal(env.count('openPr'), 1, 'the linted-out test is never published');
  assert.equal(env.count('sonarGate'), 1);
  const [judge1, judge2] = c.of('judge');
  assert.equal(judge1.reason, 'weak_test:fork_lint');
  assert.equal(judge1.retry, true);
  const json = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(json(judge1.lintFindings), json(pr1.lintFindings));
  assert.equal(judge1.lintFindings[0].rule, 'no-unused-vars');
  assert.deepEqual(json(env.calls.buildReproducerPrompt[1].lintFindings), json(judge1.lintFindings));
  assert.equal(env.calls.buildReproducerPrompt[1].retryReason, 'weak_test:fork_lint');
  assert.equal(judge2.verdict, 'still_broken');
});

test('gate on: pass 1 opens a PR, pass 2 is lint_failed → publish closes the stale PR', async (t) => {
  let lints = 0;
  const env = await setup(t, {
    sceptic: [{ veto: true, reason: 'Made up.' }],
    lintForkTest: (input) => (++lints === 1
      ? { ok: true, text: input.text, fixed: false, errors: [] }
      : { ok: false, text: input.text, fixed: false, errors: [{ rule: 'no-unused-vars', line: 4, column: 7, message: 'x' }] }),
    closeStalePr: () => ({ outcome: 'closed', number: 14, branch: 'b', summary: 'closed #14' }),
  });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.of('open_pr').map((pr) => pr.outcome), ['opened', 'lint_failed']);
  assert.equal(c.of('judge')[1].final, true);
  const [publish] = c.of('publish');
  assert.equal(publish.outcome, 'closed');
  assert.equal(publish.reason, 'stale_pr');
  assert.equal(publish.summary, 'closed #14 stale_pr');
  assert.equal(env.count('closeStalePr'), 1);
  const call = env.calls.closeStalePr[0];
  assert.deepEqual([call.issue, call.kind, call.nightId], [929, 'test', NIGHT_ID]);
  assert.equal(env.count('closePr'), 0);
  assert.equal(env.count('mergeRegressionPr'), 0);
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.reason, 'weak_test:fork_lint');
  assert.equal(record.gate.publish, 'closed');
});

test('gate on: publish fails once with github_http:502:pull, then succeeds: the issue succeeds', async (t) => {
  let tries = 0;
  const env = await setup(t, {
    fixedIn: '1.10.5',
    merge: (input) => {
      tries += 1;
      if (tries === 1) throw new Error('github_http:502:pull');
      return { outcome: 'merged', reason: null, number: input.number, headSha: input.headSha, ci: [], summary: `merged #${input.number}` };
    },
  });
  const events = [];
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: (e) => { events.push(e); }, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.equal(tries, 2);
  assert.ok(events.some((e) => e.kind === 'workflow.step.retrying' && e.nodeId === 'publish'));
  assert.equal(env.count('openPr'), 1, 'only publish runs again');
  const record = await env.record();
  assert.equal(record.verdict, 'already_fixed');
  assert.equal(record.gate.publish, 'merged');
});

test('gate on: SonarQube rejects both tests → could_not_reproduce and the PR is closed', async (t) => {
  const env = await setup(t, { gate: [{ outcome: 'failed' }, { outcome: 'failed' }] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.equal(env.count('runTirion:sceptic'), 0);
  assert.ok(!c.finished.some((f) => f.step === 'examiner'), 'the Examiner never ran');
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.reason, 'sonar_rejected:new_issues');
  assert.equal(c.of('publish')[0].outcome, 'closed');
  assert.equal(env.count('closePr'), 1);
  assert.equal(env.count('mergeRegressionPr'), 0);
  assert.equal(record.gate.publish, 'closed');
});

test('gate on: a gate that times out sends the test back as sonar_timeout, not as a rejection', async (t) => {
  const env = await setup(t, { gate: [{ outcome: 'timeout' }, { outcome: 'passed' }] });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.equal(c.of('judge')[0].reason, 'sonar_timeout');
  assert.equal(c.of('judge')[0].retry, true);
  assert.equal(c.of('judge')[1].final, true);
});

test('a recheck: the earlier lesson goes from the Scout to the prompt on both attempts, and the record names its night', async (t) => {
  const env = await setup(t, {
    reproducer: [{ kind: 'weak' }, { kind: 'good' }],
    recallLesson: async () => ({ nightId: 'night-2026-12-19', reason: 'passes_on_both', attempts: ['passes_on_both'], proofFile: null }),
  });
  const output = await env.runner.run({ root: env.root, tools: env.tools });
  assert.equal(output.status, 'succeeded');
  const prompts = env.calls['runTirion:reproducer'].map((call) => call.prompt);
  assert.equal(prompts.length, 2);
  for (const prompt of prompts) {
    assert.ok(prompt.includes(`<earlier_attempts>\nAttempt 1: ${describeRetryReason('passes_on_both')}\n</earlier_attempts>`), prompt);
  }
  assert.equal((await env.record()).recheckOf, 'night-2026-12-19');
});

test('gate on: a PR that is refused skips the gate and goes to the judge as pr_failed', async (t) => {
  const refused = () => ({
    outcome: 'refused', reason: 'secrets_scan:test/nightshift/issue-929.test.js', number: null, url: null, headSha: null,
    baseSha: null, branch: 'nightshift/issue-929-test', summary: 'refused secrets_scan',
  });
  const env = await setup(t, { openPr: refused });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.deepEqual(c.finished.map((f) => f.step), [
    'scout', 'reproducer', 'check_test', 'open_pr', 'judge', 'reproducer', 'check_test', 'open_pr', 'judge', 'publish', 'clerk',
  ]);
  assert.equal(env.count('sonarGate'), 0);
  assert.equal(c.of('judge')[0].reason, 'pr_failed:secrets_scan:test/nightshift/issue-929.test.js');
  assert.equal(c.of('judge')[1].final, true);
  assert.equal(c.of('publish')[0].outcome, 'none');
  assert.equal(c.of('publish')[0].reason, 'no_pr');
  const record = await env.record();
  assert.equal(record.verdict, 'could_not_reproduce');
  assert.equal(record.gate.mode, 'sonar');
  assert.equal(record.gate.testPr, null);
});

test('gate on: a proof that cannot be converted goes to the judge as pr_failed:fork_test', async (t) => {
  const env = await setup(t, { toForkTest: () => ({ ok: false, reason: 'require_not_allowed', module: 'fs' }) });
  const c = collector();
  const output = await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  assert.equal(output.status, 'succeeded');
  assert.equal(c.of('open_pr')[0].outcome, 'not_converted');
  assert.equal(c.of('judge')[0].reason, 'pr_failed:fork_test:fs');
  assert.equal(env.count('openPr'), 0);
});

test('gate on: a weak test never reaches open_pr (check_test → judge)', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const c = collector();
  await env.runner.run({ root: env.root, tools: env.tools, onEvent: c.onEvent, config: GATE_CONFIG });
  const steps = c.finished.map((f) => f.step);
  assert.deepEqual(steps.slice(0, 4), ['scout', 'reproducer', 'check_test', 'judge']);
  assert.equal(env.count('openPr'), 1, 'only the good test is published');
});
