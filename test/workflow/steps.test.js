// Black-box tests of src/workflow/steps.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_ATTEMPTS, DEFAULT_FORK_DIR, STEP_IDS, VERSION_LEVEL_NOTE, REAL_STEP_TOOLS,
  checkStepConfig, createStepDeps, scoutStep, reproducerStep, checkTestStep, probeFilePath,
  examinerStep, scepticStep, judgeStep, clerkStep,
} from '../../src/workflow/steps.js';
import { DEFAULT_WORK_ROOT, PROJECT_ROOT } from '../../src/tools/worktree.js';
import { SCEPTIC_SCHEMA, buildScepticPrompt } from '../../src/agents/sceptic.js';
import { describeRetryReason } from '../../src/agents/reproducer.js';
import { sessionIdFor } from '../../src/tools/run_tirion.js';
import { readRecord, writeRecord } from '../../src/tools/ledger.js';
import {
  REPORTED, LATEST, NOW, GOOD_EXPECTED, bugIssue, featureIssue, proofSource, makeRun, makeTools, tempRoot, baseConfig,
} from '../fixtures/workflow/fakes.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const plain = (value) => assert.deepEqual(JSON.parse(JSON.stringify(value)), value);

async function setup(t, scenario = {}, configExtra = {}) {
  const root = await tempRoot(t);
  const fake = makeTools(scenario);
  const config = baseConfig(root, configExtra);
  const deps = createStepDeps({ config, tools: fake.tools, now: () => NOW });
  return { root, rawConfig: config, config: deps.config, deps, ...fake };
}

/** Runs scout → reproducer → check_test (→ examiner) for attempt 1 with the given scenario. */
async function through(env, stop = 'examiner', issue = 929) {
  const scout = await scoutStep({ issue }, env.deps);
  const rep = await reproducerStep({ issue, scout, judge: null }, env.deps, {});
  if (stop === 'reproducer') return { scout, rep };
  const check = await checkTestStep({ issue, scout, rep }, env.deps);
  if (stop === 'check_test') return { scout, rep, check };
  const exam = await examinerStep({ issue, scout, rep, check }, env.deps);
  return { scout, rep, check, exam };
}

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

test('constants', () => {
  assert.equal(MAX_ATTEMPTS, 2);
  assert.deepEqual([...STEP_IDS], ['scout', 'reproducer', 'check_test', 'examiner', 'sceptic', 'judge', 'clerk']);
  assert.ok(Object.isFrozen(STEP_IDS));
  assert.ok(Object.isFrozen(REAL_STEP_TOOLS));
  assert.equal(VERSION_LEVEL_NOTE, 'version level: commit bisect not built, so no fixing commit is named');
  assert.equal(DEFAULT_FORK_DIR, path.resolve(PROJECT_ROOT, '..', 'dayjs-nightshift'));
  assert.ok(path.isAbsolute(DEFAULT_FORK_DIR));
  assert.equal(path.basename(DEFAULT_FORK_DIR), 'dayjs-nightshift');
  assert.equal(path.dirname(DEFAULT_FORK_DIR), path.dirname(PROJECT_ROOT));
  for (const fn of Object.values(REAL_STEP_TOOLS)) assert.equal(typeof fn, 'function');
});

// ---------------------------------------------------------------------------
// checkStepConfig
// ---------------------------------------------------------------------------

const minimal = () => ({
  root: path.resolve('C:\\repo'),
  tirionExe: path.resolve('C:\\t\\tirion.exe'),
  nightId: 'night-2026-12-21',
  reproducerModel: 'claude-opus-5-5',
  scepticModel: 'claude-sonnet-5-5',
  costCapUsd: 1,
});

test('checkStepConfig fills every default and the derived folders', () => {
  const input = minimal();
  const out = checkStepConfig(input);
  assert.notEqual(out, input);
  assert.equal(out.root, input.root);
  assert.equal(out.forkDir, DEFAULT_FORK_DIR);
  assert.equal(out.workRoot, DEFAULT_WORK_ROOT);
  assert.equal(out.tirionExe, input.tirionExe);
  assert.equal(out.nightId, 'night-2026-12-21');
  assert.equal(out.reproducerModel, 'claude-opus-5-5');
  assert.equal(out.scepticModel, 'claude-sonnet-5-5');
  assert.equal(out.providerProfile, 'claude-plan');
  assert.equal(out.costCapUsd, 1);
  assert.equal(out.reproducerTimeoutSec, 900);
  assert.equal(out.scepticTimeoutSec, 300);
  assert.equal(out.reproducerMaxRequests, 40);
  assert.equal(out.scepticMaxRequests, 8);
  assert.equal(out.tz, 'UTC');
  assert.equal(out.token, undefined);
  assert.equal(out.fetch, globalThis.fetch);
  assert.equal(out.ledgerDir, path.join(input.root, 'runs', 'ledger'));
  assert.equal(out.cacheDir, path.join(input.root, '.cache'));
  assert.equal(out.proofsDir, path.join(input.root, 'proofs'));
});

test('checkStepConfig keeps given values', () => {
  const fetch = async () => {};
  const out = checkStepConfig({
    ...minimal(), forkDir: path.resolve('C:\\fork x'), workRoot: path.resolve('C:\\work y'), providerProfile: 'other',
    reproducerTimeoutSec: 60, scepticTimeoutSec: 30, reproducerMaxRequests: 5, scepticMaxRequests: 2, tz: 'Europe/London',
    token: 'tok', fetch,
  });
  assert.equal(out.forkDir, path.resolve('C:\\fork x'));
  assert.equal(out.workRoot, path.resolve('C:\\work y'));
  assert.equal(out.providerProfile, 'other');
  assert.equal(out.reproducerTimeoutSec, 60);
  assert.equal(out.scepticTimeoutSec, 30);
  assert.equal(out.reproducerMaxRequests, 5);
  assert.equal(out.scepticMaxRequests, 2);
  assert.equal(out.tz, 'Europe/London');
  assert.equal(out.token, 'tok');
  assert.equal(out.fetch, fetch);
});

test('checkStepConfig requires a nightId: missing or invalid is a TypeError naming it', () => {
  const { nightId, ...withoutNight } = minimal();
  assert.ok(nightId);
  assert.throws(() => checkStepConfig(withoutNight), TypeError);
  for (const bad of ['a/b', '', '-x', 'night 1', 'x'.repeat(65)]) {
    assert.throws(() => checkStepConfig({ ...minimal(), nightId: bad }), { name: 'TypeError', message: `invalid nightId: ${bad}` }, bad);
  }
  assert.throws(() => checkStepConfig({ ...minimal(), nightId: 5 }), TypeError);
  for (const good of ['n', 'A1._-z', 'x'.repeat(64)]) assert.equal(checkStepConfig({ ...minimal(), nightId: good }).nightId, good);
});

test('checkStepConfig refuses equal models with the stated message', () => {
  assert.throws(() => checkStepConfig({ ...minimal(), scepticModel: 'claude-opus-5-5' }),
    { name: 'TypeError', message: 'reproducerModel and scepticModel must differ' });
});

for (const [name, patch] of [
  ['root relative', { root: 'repo' }],
  ['tirionExe relative', { tirionExe: 'tirion.exe' }],
  ['forkDir relative', { forkDir: 'fork' }],
  ['workRoot relative', { workRoot: 'work' }],
  ['reproducerModel empty', { reproducerModel: '' }],
  ['scepticModel missing', { scepticModel: undefined }],
  ['providerProfile empty', { providerProfile: '' }],
  ['costCapUsd 0', { costCapUsd: 0 }],
  ['costCapUsd negative', { costCapUsd: -1 }],
  ['costCapUsd Infinity', { costCapUsd: Infinity }],
  ['costCapUsd NaN', { costCapUsd: NaN }],
  ['costCapUsd string', { costCapUsd: '1' }],
  ['reproducerTimeoutSec 0', { reproducerTimeoutSec: 0 }],
  ['scepticTimeoutSec 1.5', { scepticTimeoutSec: 1.5 }],
  ['reproducerMaxRequests -1', { reproducerMaxRequests: -1 }],
  ['scepticMaxRequests 0', { scepticMaxRequests: 0 }],
  ['tz empty', { tz: '' }],
  ['fetch not a function', { fetch: 'x' }],
]) {
  test(`checkStepConfig throws TypeError: ${name}`, () => {
    assert.throws(() => checkStepConfig({ ...minimal(), ...patch }), TypeError);
  });
}

test('checkStepConfig throws TypeError for a non-object', () => {
  for (const bad of [null, undefined, 5, 'x']) assert.throws(() => checkStepConfig(bad), TypeError);
});

// ---------------------------------------------------------------------------
// createStepDeps
// ---------------------------------------------------------------------------

test('createStepDeps replaces only the given tools and keeps the rest real', () => {
  const fake = async () => ({});
  const deps = createStepDeps({ config: minimal(), tools: { runTirion: fake } });
  assert.equal(deps.tools.runTirion, fake);
  assert.equal(deps.tools.decideVerdict, REAL_STEP_TOOLS.decideVerdict);
  assert.equal(deps.tools.writeRecord, REAL_STEP_TOOLS.writeRecord);
  assert.equal(deps.now, Date.now);
  assert.equal(deps.run, undefined);
  assert.equal(deps.config.ledgerDir, path.join(minimal().root, 'runs', 'ledger'));
});

test('createStepDeps keeps now and run', () => {
  const now = () => 5;
  const run = async () => ({});
  const deps = createStepDeps({ config: minimal(), now, run });
  assert.equal(deps.now, now);
  assert.equal(deps.run, run);
});

test('createStepDeps throws TypeError for bad input', () => {
  assert.throws(() => createStepDeps({ config: { ...minimal(), scepticModel: 'claude-opus-5-5' } }), TypeError);
  assert.throws(() => createStepDeps({ config: minimal(), tools: 5 }), TypeError);
  assert.throws(() => createStepDeps({ config: minimal(), tools: { runTirion: 'x' } }), TypeError);
  assert.throws(() => createStepDeps({ config: minimal(), now: 5 }), TypeError);
});

// ---------------------------------------------------------------------------
// scoutStep
// ---------------------------------------------------------------------------

test('scout: a picked bug report is ready with its versions', async (t) => {
  const env = await setup(t);
  const out = await scoutStep({ issue: 929 }, env.deps);
  const issue = bugIssue(929);
  assert.deepEqual(out, {
    outcome: 'ready',
    issue: { number: 929, title: issue.title, body: issue.body },
    reportedVersion: REPORTED,
    versionSource: 'issue_text',
    latestVersion: LATEST,
    tz: 'UTC',
    reason: null,
    summary: `ready ${REPORTED} (issue_text), latest ${LATEST}`,
  });
  plain(out);
  const call = env.calls.fetchIssue[0];
  assert.equal(call.number, 929);
  assert.equal(call.fetch, env.config.fetch);
  assert.equal(call.cacheDir, path.join(env.root, '.cache'));
  assert.equal(call.now, env.deps.now);
  assert.equal(env.calls.npmVersions[0].cacheDir, path.join(env.root, '.cache'));
});

test('scout: the token reaches fetchIssue, and tz comes from config', async (t) => {
  const env = await setup(t, {}, { token: 'secret-token', tz: 'Asia/Tokyo' });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.equal(env.calls.fetchIssue[0].token, 'secret-token');
  assert.equal(out.tz, 'Asia/Tokyo');
});

for (const outcome of ['not_found', 'rate_limited']) {
  test(`scout: an unavailable issue (${outcome}) is a not_checked value, not a throw`, async (t) => {
    const env = await setup(t, { issues: { 929: outcome === 'not_found' ? null : 'rate_limited' } });
    const out = await scoutStep({ issue: 929 }, env.deps);
    assert.equal(out.outcome, 'not_checked');
    assert.equal(out.reason, `issue_unavailable:${outcome}`);
    assert.equal(out.issue, null);
    assert.equal(out.reportedVersion, null);
    assert.equal(out.versionSource, null);
    assert.equal(out.latestVersion, null);
    assert.equal(out.summary, `not_checked issue_unavailable:${outcome}`);
    plain(out);
  });
}

test('scout: a dropped issue (feature request) is recorded as not_checked', async (t) => {
  const env = await setup(t, { issues: { 1: featureIssue(1) } });
  const out = await scoutStep({ issue: 1 }, env.deps);
  assert.equal(out.outcome, 'not_checked');
  assert.equal(out.reason, 'dropped:feature_request');
  assert.equal(out.reportedVersion, null);
  assert.equal(out.latestVersion, LATEST);
  assert.equal(out.summary, 'not_checked dropped:feature_request');
});

test("scout: an issue in neither list is 'dropped:not_picked'", async (t) => {
  const env = await setup(t);
  env.tools.pickCandidates = () => ({ candidates: [], dropped: [] });
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools });
  const out = await scoutStep({ issue: 929 }, deps);
  assert.equal(out.outcome, 'not_checked');
  assert.equal(out.reason, 'dropped:not_picked');
});

test('scout: fetchIssue and npmVersions rejections pass through', async (t) => {
  const env = await setup(t, { issues: { 929: 'throw' } });
  await assert.rejects(scoutStep({ issue: 929 }, env.deps), /GitHub unreachable/);
  const env2 = await setup(t, { npmThrow: true });
  await assert.rejects(scoutStep({ issue: 929 }, env2.deps), /npm registry unreachable/);
});

test('scout: issue not a positive integer → TypeError', async (t) => {
  const env = await setup(t);
  for (const bad of [0, -1, 1.5, '929', null]) await assert.rejects(scoutStep({ issue: bad }, env.deps), TypeError);
});

// ---------------------------------------------------------------------------
// reproducerStep
// ---------------------------------------------------------------------------

test('reproducer: a written proof is copied to the cache and its Tirion call is fully configured', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const signal = new AbortController().signal;
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, { signal });
  const proofFile = path.join(env.root, '.cache', 'proofs', 'issue-929-attempt-1.test.cjs');
  const text = proofSource('good');
  assert.equal(rep.outcome, 'written');
  assert.equal(rep.attempt, 1);
  assert.equal(rep.retryReason, null);
  assert.equal(rep.proofFile, proofFile);
  assert.equal(await readFile(proofFile, 'utf8'), text);
  assert.equal(rep.proofSha256, sha256(text));
  assert.equal(rep.tirionOutcome, 'written');
  assert.equal(rep.reason, null);
  assert.equal(rep.costUsd, 0.2);
  assert.equal(rep.modelRequests, 3);
  assert.equal(rep.summary, 'written attempt 1');
  plain(rep);

  const dir = path.join(env.config.workRoot, 'issue-929');
  const prep = env.calls.prepareWorktree[0];
  assert.equal(prep.forkDir, env.config.forkDir);
  assert.equal(prep.workRoot, env.config.workRoot);
  assert.equal(prep.issue, 929);
  assert.equal(env.count('resetWorktree'), 0, 'a created worktree is not reset');
  const call = env.calls.runTirion[0];
  assert.equal(call.role, 'reproducer');
  assert.equal(call.issue, 929);
  assert.equal(call.nightId, env.config.nightId, 'the night goes into the Tirion session id');
  assert.equal(call.nightId, 'night-2026-12-20');
  assert.equal(call.cwd, dir);
  assert.equal(call.model, 'claude-opus-5-5');
  assert.equal(call.providerProfile, 'claude-plan');
  assert.equal(call.timeoutSec, 900);
  assert.equal(call.maxRequests, 40);
  assert.equal(call.costCapUsd, 1);
  assert.equal(call.tirionExe, env.config.tirionExe);
  assert.equal(call.signal, signal);
  assert.equal(typeof call.prompt, 'string');
  assert.ok(call.prompt.includes('#929'));
  const promptInput = env.calls.buildReproducerPrompt[0];
  assert.deepEqual(promptInput.issue, scout.issue);
  assert.equal(promptInput.reportedVersion, REPORTED);
  assert.equal(promptInput.latestVersion, LATEST);
  assert.equal(promptInput.retryReason, null);
  assert.equal(promptInput.tz, 'UTC');
});

test('reproducer: a Tirion timeout is a no_proof value (unsettled), not a throw', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'timeout', cost: 0.3 }] });
  const { rep } = await through(env, 'reproducer');
  assert.equal(rep.outcome, 'no_proof');
  assert.equal(rep.attempt, 1);
  assert.equal(rep.tirionOutcome, 'timeout');
  assert.equal(rep.reason, 'exit_143');
  assert.equal(rep.proofFile, null);
  assert.equal(rep.proofSha256, null);
  assert.equal(rep.costUsd, 0.3);
  assert.equal(rep.summary, 'no_proof attempt 1: exit_143');
  plain(rep);
});

test('reproducer: a failed Tirion run and a missing proof are no_proof', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'failed' }] });
  const { rep } = await through(env, 'reproducer');
  assert.equal(rep.outcome, 'no_proof');
  assert.equal(rep.tirionOutcome, 'failed');
  assert.equal(rep.reason, 'boom');

  const env2 = await setup(t, { reproducer: [{ kind: 'missing' }] });
  const out2 = await through(env2, 'reproducer');
  assert.equal(out2.rep.outcome, 'no_proof');
  assert.equal(out2.rep.tirionOutcome, 'proof_missing');
  assert.equal(out2.rep.reason, 'proof_missing');
});

test('reproducer: costUsd is 0 when Tirion reported no cost', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'timeout', cost: null }] });
  const { rep } = await through(env, 'reproducer');
  assert.equal(rep.costUsd, 0);
});

test('reproducer: a failed worktree stops before Tirion', async (t) => {
  const env = await setup(t, { prepare: { outcome: 'failed', reason: 'git_failed', step: 'add', code: 128, stderr: 'fatal' } });
  const { rep } = await through(env, 'reproducer');
  assert.equal(rep.outcome, 'no_proof');
  assert.equal(rep.reason, 'worktree_failed:add');
  assert.equal(rep.tirionOutcome, null);
  assert.equal(rep.costUsd, 0);
  assert.equal(env.count('runTirion'), 0);
});

test('reproducer: a reused worktree is reset first; dirty stops before Tirion', async (t) => {
  const env = await setup(t, { reset: { outcome: 'dirty', reason: 'changes_left', changes: ['?? x'] } });
  await mkdir(path.join(env.config.workRoot, 'issue-929'), { recursive: true });
  const { rep } = await through(env, 'reproducer');
  assert.equal(env.count('resetWorktree'), 1);
  assert.equal(env.calls.resetWorktree[0].dir, path.join(env.config.workRoot, 'issue-929'));
  assert.equal(rep.outcome, 'no_proof');
  assert.equal(rep.reason, 'worktree_dirty:changes_left');
  assert.equal(env.count('runTirion'), 0);
});

test('reproducer: a rerun after a crash (reused worktree) resets it and writes the proof again', async (t) => {
  const env = await setup(t);
  await mkdir(path.join(env.config.workRoot, 'issue-929'), { recursive: true });
  const { rep } = await through(env, 'reproducer');
  assert.equal(env.count('resetWorktree'), 1);
  assert.equal(rep.outcome, 'written');
});

test('reproducer: attempt 2 carries the judge reason and resets the reused worktree first', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = { attempt: 1, retry: true, final: false, reason: 'weak_test:expected_not_in_issue' };
  const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.equal(rep.attempt, 2);
  assert.equal(rep.retryReason, 'weak_test:expected_not_in_issue');
  assert.equal(rep.proofFile, path.join(env.root, '.cache', 'proofs', 'issue-929-attempt-2.test.cjs'));
  assert.equal(env.count('resetWorktree'), 1);
  assert.equal(env.calls.buildReproducerPrompt[1].retryReason, 'weak_test:expected_not_in_issue');
  assert.ok(env.calls.runTirion[1].prompt.includes(describeRetryReason('weak_test:expected_not_in_issue')));
  assert.equal(env.calls.runTirion[1].nightId, env.calls.runTirion[0].nightId, 'the same night on attempt 2');
  // The first attempt's proof survives the reset in the cache.
  assert.equal(await readFile(path.join(env.root, '.cache', 'proofs', 'issue-929-attempt-1.test.cjs'), 'utf8'), proofSource('weak'));
});

test('reproducer: attempt 1 passes notFoundValues [] to buildReproducerPrompt', async (t) => {
  const env = await setup(t);
  await through(env, 'reproducer');
  assert.deepEqual(env.calls.buildReproducerPrompt[0].notFoundValues, []);
  assert.ok(!env.calls.runTirion[0].prompt.includes('Values your test asserts that the issue does not write'));
});

test('reproducer: attempt 2 passes the judge\'s notFound as notFoundValues, shown in the retry prompt', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = { attempt: 1, retry: true, final: false, reason: 'weak_test:expected_not_in_issue', notFound: ['37 months', 37.5] };
  const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.equal(rep.attempt, 2);
  assert.deepEqual(env.calls.buildReproducerPrompt[1].notFoundValues, ['37 months', 37.5]);
  assert.equal(env.calls.buildReproducerPrompt[1].tz, scout.tz);
  assert.ok(env.calls.runTirion[1].prompt.includes('Values your test asserts that the issue does not write: "37 months", 37.5'));
});

for (const [name, notFound] of [['missing', undefined], ['null', null], ['a string', '37 months'], ['an object', { 0: 37 }]]) {
  test(`reproducer: attempt 2 with judge.notFound ${name} passes notFoundValues []`, async (t) => {
    const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
    const scout = await scoutStep({ issue: 929 }, env.deps);
    await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
    const judge = { attempt: 1, retry: true, final: false, reason: 'weak_test:expected_not_in_issue' };
    if (notFound !== undefined) judge.notFound = notFound;
    const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
    assert.equal(rep.attempt, 2);
    assert.deepEqual(env.calls.buildReproducerPrompt[1].notFoundValues, []);
  });
}

test('reproducer and sceptic: another night\'s config passes its own nightId to every Tirion call', async (t) => {
  const ids = [];
  for (const nightId of ['night-2026-12-20', 'night-2026-12-21']) {
    const env = await setup(t, {}, { nightId });
    const { scout, rep, exam } = await through(env);
    await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
    assert.deepEqual(env.calls.runTirion.map((c) => [c.role, c.nightId]), [['reproducer', nightId], ['sceptic', nightId]]);
    ids.push(...env.calls.runTirion.map((c) => sessionIdFor({ issue: c.issue, role: c.role, nightId: c.nightId })));
  }
  assert.equal(new Set(ids).size, 4, 'four distinct Tirion sessions over the two nights');
});

test('reproducer: wiring bugs are TypeErrors', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await assert.rejects(reproducerStep({ issue: 0, scout, judge: null }, env.deps, {}), TypeError);
  await assert.rejects(reproducerStep({ issue: 929, scout: { ...scout, outcome: 'not_checked' }, judge: null }, env.deps, {}), TypeError);
  await assert.rejects(reproducerStep({ issue: 929, scout, judge: { attempt: 1, retry: false, final: true, reason: 'x' } }, env.deps, {}), TypeError);
  await assert.rejects(reproducerStep({ issue: 929, scout, judge: { attempt: 2, retry: true, final: false, reason: 'x' } }, env.deps, {}), TypeError);
  assert.equal(env.count('runTirion'), 0);
});

// ---------------------------------------------------------------------------
// checkTestStep
// ---------------------------------------------------------------------------

test('check_test: a test whose expected value comes from the issue is ok; latest run summarised', async (t) => {
  const env = await setup(t);
  const { rep, check } = await through(env, 'check_test');
  const run = makeRun(LATEST, 'failed_assertion');
  assert.equal(check.ok, true);
  assert.equal(check.attempt, 1);
  assert.deepEqual(check.reasons, []);
  assert.deepEqual(check.latest, {
    kind: 'repro', attempt: 1, version: LATEST, outcome: 'failed_assertion', reason: run.reason, tz: 'UTC',
    tzOffsetMinutes: 0, tests: run.tests, failures: run.failures,
  });
  assert.deepEqual(check.checked, [{ method: 'equal', value: GOOD_EXPECTED, found: true }]);
  assert.equal(check.summary, 'ok latest failed_assertion');
  plain(check);
  assert.equal(env.calls.installVersion[0].version, LATEST);
  assert.equal(env.calls.installVersion[0].cacheDir, path.join(env.root, '.cache'));
  const repro = env.calls.runRepro[0];
  assert.equal(repro.testFile, rep.proofFile);
  assert.equal(repro.versionDir, path.join(env.root, '.cache', 'dayjs', LATEST));
  assert.equal(repro.expectedVersion, LATEST);
  assert.equal(repro.tz, 'UTC');
  const issue = bugIssue(929);
  assert.equal(env.calls.checkTest[0].issueText, `${issue.title}\n${issue.body}`);
});

test('check_test: a made-up expected value is a weak test', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }] });
  const { check } = await through(env, 'check_test');
  assert.equal(check.ok, false);
  assert.deepEqual(check.reasons, ['expected_not_in_issue', 'no_expected_from_issue']);
  assert.equal(check.summary, 'weak expected_not_in_issue,no_expected_from_issue');
  assert.equal(check.latest.version, LATEST);
});

test('check_test: an unsafe proof is not run', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'unsafe' }] });
  const { check } = await through(env, 'check_test');
  assert.equal(check.ok, false);
  assert.deepEqual(check.reasons, ['unsafe_proof:require_not_allowed']);
  assert.equal(check.latest, null);
  assert.deepEqual(check.checked, []);
  assert.equal(env.count('runRepro'), 0);
  assert.equal(env.count('installVersion'), 0);
});

test('check_test: a crash on the latest version is weak, crashed_latest first', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'crash' }] });
  const { check } = await through(env, 'check_test');
  assert.equal(check.ok, false);
  assert.equal(check.reasons[0], 'crashed_latest:load_error');
  assert.equal(check.latest.outcome, 'crashed');
});

test('check_test: the latest version not installing throws (the retry runs it again)', async (t) => {
  const env = await setup(t, { installs: { [LATEST]: 'install_failed' } });
  const { scout, rep } = await through(env, 'reproducer');
  await assert.rejects(checkTestStep({ issue: 929, scout, rep }, env.deps), /install_failed:1\.11\.13:/);
});

test('check_test: bad rep is a TypeError', async (t) => {
  const env = await setup(t);
  const { scout, rep } = await through(env, 'reproducer');
  await assert.rejects(checkTestStep({ issue: 0, scout, rep }, env.deps), TypeError);
  await assert.rejects(checkTestStep({ issue: 929, scout, rep: { ...rep, outcome: 'no_proof' } }, env.deps), TypeError);
  await assert.rejects(checkTestStep({ issue: 929, scout, rep: { ...rep, attempt: 0 } }, env.deps), TypeError);
});

// ---------------------------------------------------------------------------
// probeFilePath, examinerStep
// ---------------------------------------------------------------------------

test('probeFilePath names the file by issue and the first 12 hex of the proof hash', () => {
  const hash = 'abcdef0123456789'.repeat(4);
  assert.equal(probeFilePath('C:\\c d', 929, hash), path.join('C:\\c d', 'probes', 'issue-929-abcdef012345.json'));
});

test('examiner: fails on both versions → no fix search, version level, no duplicate', async (t) => {
  const env = await setup(t);
  const { check, exam } = await through(env);
  assert.equal(exam.attempt, 1);
  assert.equal(exam.reported.kind, 'repro');
  assert.equal(exam.reported.version, REPORTED);
  assert.equal(exam.reported.outcome, 'failed_assertion');
  assert.deepEqual(exam.latest, check.latest);
  assert.equal(exam.fixVersion, null);
  assert.equal(exam.fixSearch, null);
  assert.equal(exam.duplicateOf, null);
  assert.equal(exam.commit, null);
  assert.equal(exam.failingLine, null);
  assert.equal(exam.level, 'version');
  assert.deepEqual(exam.notes, []);
  assert.equal(exam.summary, 'reported failed_assertion, latest failed_assertion');
  assert.equal(env.count('findFixVersion'), 0);
  plain(exam);
});

test('examiner: fixed in between → fix search finds the first good version and saves its probes', async (t) => {
  const env = await setup(t, { fixedIn: '1.10.5' });
  const { rep, exam } = await through(env);
  assert.equal(exam.latest.outcome, 'passed');
  assert.equal(exam.fixVersion, '1.10.5');
  assert.equal(exam.fixSearch.outcome, 'found');
  assert.equal(exam.fixSearch.firstGood, '1.10.5');
  assert.equal(exam.fixSearch.lastBad, '1.10.4');
  assert.ok(exam.fixSearch.probes.length > 0);
  assert.ok(exam.fixSearch.probes.every((p) => p.saved === false));
  assert.equal(exam.summary, 'reported failed_assertion, latest passed, fix 1.10.5');
  const findInput = env.calls.findFixVersion[0];
  assert.equal(findInput.reported, REPORTED);
  assert.equal(findInput.latest, LATEST);
  const saved = JSON.parse(await readFile(probeFilePath(env.config.cacheDir, 929, rep.proofSha256), 'utf8'));
  assert.equal(saved.issue, 929);
  assert.equal(saved.proofSha256, rep.proofSha256);
  const expected = Object.fromEntries(exam.fixSearch.probes.map((p) => [p.version, p.outcome]));
  assert.deepEqual(saved.saved, expected);
  plain(exam);
});

test('examiner: a rerun after a crash in the fix search repeats no probe', async (t) => {
  let crash = true;
  const env = await setup(t, { fixedIn: '1.10.5', reproThrow: (v) => crash && v === '1.10.5' });
  const { scout, rep, check } = await through(env, 'check_test');
  await assert.rejects(examinerStep({ issue: 929, scout, rep, check }, env.deps), /runRepro crashed on 1\.10\.5/);
  const probedFirst = env.calls.runRepro.map((c) => c.expectedVersion).filter((v) => v !== REPORTED && v !== LATEST);
  assert.ok(probedFirst.includes('1.10.4'));
  const before = env.calls.runRepro.length;

  crash = false;
  const exam = await examinerStep({ issue: 929, scout, rep, check }, env.deps);
  const rerun = env.calls.runRepro.slice(before).map((c) => c.expectedVersion);
  assert.ok(!rerun.includes('1.10.4'), `1.10.4 probed again: ${rerun}`);
  assert.equal(exam.fixVersion, '1.10.5');
  const p4 = exam.fixSearch.probes.find((p) => p.version === '1.10.4');
  assert.equal(p4.saved, true);
  assert.equal(exam.fixSearch.probes.find((p) => p.version === '1.10.5').saved, false);
});

test('examiner: a saved probe file of another proof is never read', async (t) => {
  const env = await setup(t, { fixedIn: '1.10.5' });
  const { scout, rep, check } = await through(env, 'check_test');
  const other = 'f'.repeat(64);
  const file = probeFilePath(env.config.cacheDir, 929, other);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ issue: 929, proofSha256: other, saved: { '1.10.4': 'passed', '1.10.0': 'passed' } }));
  const exam = await examinerStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(exam.fixVersion, '1.10.5');
  assert.ok(exam.fixSearch.probes.every((p) => p.saved === false));
});

test('examiner: reported equals latest → the reported run is check_test\'s latest run', async (t) => {
  const env = await setup(t);
  const { scout, rep, check } = await through(env, 'check_test');
  const installsBefore = env.count('installVersion');
  const exam = await examinerStep({ issue: 929, scout: { ...scout, reportedVersion: LATEST }, rep, check }, env.deps);
  assert.deepEqual(exam.reported, check.latest);
  assert.equal(env.count('installVersion'), installsBefore);
});

test('examiner: the reported version not installing gives no reported run and a note', async (t) => {
  const env = await setup(t, { installs: { [REPORTED]: 'not_found' } });
  const { exam } = await through(env);
  assert.equal(exam.reported, null);
  assert.ok(exam.notes.includes(`install_failed:${REPORTED}:not_found`), exam.notes.join(';'));
  assert.equal(exam.summary, 'reported not_run, latest failed_assertion');
});

test('examiner: duplicates come from groupDuplicates over the ledger without this issue', async (t) => {
  const env = await setup(t);
  await writeRecord({ dir: env.config.ledgerDir, record: { issue: 100, commit: 'abc' } });
  await writeRecord({ dir: env.config.ledgerDir, record: { issue: 929, commit: 'abc' } });
  const real = env.tools.groupDuplicates;
  env.tools.groupDuplicates = (records) => {
    real(records);
    return { groups: [], duplicateOf: { 929: 100 } };
  };
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools });
  const scout = await scoutStep({ issue: 929 }, deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, deps, {});
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.duplicateOf, 100);
  assert.ok(exam.summary.endsWith(', duplicate of #100'), exam.summary);
  assert.equal(env.calls.listRecords[0].dir, env.config.ledgerDir);
  const records = env.calls.groupDuplicates[0];
  const mine = records.filter((r) => r.issue === 929);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].commit, null);
  assert.equal(mine[0].failingLine, null);
  assert.ok(records.some((r) => r.issue === 100));
});

test('examiner: bad check is a TypeError; tool errors pass through', async (t) => {
  const env = await setup(t);
  const { scout, rep, check } = await through(env, 'check_test');
  await assert.rejects(examinerStep({ issue: 929, scout, rep, check: null }, env.deps), TypeError);
  await assert.rejects(examinerStep({ issue: 929, scout, rep, check: { ...check, attempt: 2 } }, env.deps), TypeError);
  await assert.rejects(examinerStep({ issue: 929, scout, rep, check: { ...check, ok: false } }, env.deps), TypeError);
  await assert.rejects(examinerStep({ issue: 929, scout, rep: { ...rep, attempt: 'x' }, check }, env.deps), TypeError);
  const env2 = await setup(t, { reproThrow: (v) => v === REPORTED });
  const out = await through(env2, 'check_test');
  await assert.rejects(examinerStep({ issue: 929, ...out }, env2.deps), /runRepro crashed/);
});

// ---------------------------------------------------------------------------
// scepticStep
// ---------------------------------------------------------------------------

test('sceptic: runs on a final verdict, read-only folder, its own model, only issue + proof in the prompt', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  const signal = new AbortController().signal;
  const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, { signal });
  assert.deepEqual(out, {
    attempt: 1, skipped: false, outcome: 'ok', veto: false, reason: 'Faithful to the report.', costUsd: 0.05,
    modelRequests: 1, summary: 'no veto: Faithful to the report.',
  });
  const call = env.calls['runTirion:sceptic'][0];
  const cwd = path.join(env.config.workRoot, 'issue-929-sceptic');
  assert.equal(call.role, 'sceptic');
  assert.equal(call.issue, 929);
  assert.equal(call.nightId, 'night-2026-12-20');
  assert.equal(call.cwd, cwd);
  assert.ok(existsSync(cwd));
  assert.deepEqual(readdirSync(cwd), []);
  assert.deepEqual(call.schema, SCEPTIC_SCHEMA);
  assert.equal(call.model, 'claude-sonnet-5-5');
  assert.equal(call.providerProfile, 'claude-plan');
  assert.equal(call.timeoutSec, 300);
  assert.equal(call.maxRequests, 8);
  assert.equal(call.costCapUsd, 1);
  assert.equal(call.tirionExe, env.config.tirionExe);
  assert.equal(call.signal, signal);
  assert.equal(call.prompt, buildScepticPrompt({ issue: scout.issue, testSource: proofSource('good') }));
});

test('sceptic: the prompt gets tz: scout.tz (default UTC)', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  assert.equal(scout.tz, 'UTC');
  assert.equal(env.calls.buildScepticPrompt[0].tz, 'UTC');
  assert.ok(env.calls['runTirion:sceptic'][0].prompt.replace(/\s+/g, ' ').includes('in the time zone UTC'));
});

test('sceptic: a configured zone reaches the Sceptic\'s prompt through scout.tz', async (t) => {
  const env = await setup(t, {}, { tz: 'Asia/Kolkata' });
  const { scout, rep, exam } = await through(env);
  assert.equal(scout.tz, 'Asia/Kolkata');
  await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  const input = env.calls.buildScepticPrompt[0];
  assert.equal(input.tz, 'Asia/Kolkata');
  const call = env.calls['runTirion:sceptic'][0];
  assert.equal(call.prompt, buildScepticPrompt({ issue: scout.issue, testSource: proofSource('good'), tz: 'Asia/Kolkata' }));
  assert.ok(call.prompt.replace(/\s+/g, ' ').includes('in the time zone Asia/Kolkata, and sets the version and the zone itself'));
});

test('sceptic: a veto', async (t) => {
  const env = await setup(t, { sceptic: [{ veto: true, reason: 'Expected value is made up.' }] });
  const { scout, rep, exam } = await through(env);
  const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  assert.equal(out.veto, true);
  assert.equal(out.outcome, 'ok');
  assert.equal(out.reason, 'Expected value is made up.');
  assert.equal(out.summary, 'veto: Expected value is made up.');
});

for (const [name, answer, outcome, reason] of [
  ['timeout', { outcome: 'timeout', reason: 'exit_143' }, 'timeout', 'sceptic_timeout:exit_143'],
  ['failed', { outcome: 'failed', reason: 'boom' }, 'failed', 'sceptic_failed:boom'],
  ['schema_invalid', { outcome: 'ok', output: { veto: 'no', reason: 'x' } }, 'schema_invalid', 'sceptic_schema_invalid:veto_not_boolean'],
]) {
  test(`sceptic: fails closed on ${name}: counts as a veto`, async (t) => {
    const env = await setup(t, { sceptic: [answer] });
    const { scout, rep, exam } = await through(env);
    const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
    assert.equal(out.skipped, false);
    assert.equal(out.outcome, outcome);
    assert.equal(out.veto, true);
    assert.equal(out.reason, reason);
    assert.equal(out.summary, `veto: ${reason}`);
  });
}

test('sceptic: skipped when its answer cannot change the outcome (unsettled)', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  const unsettled = { ...exam, latest: { ...exam.latest, outcome: 'passed' }, fixVersion: null };
  const out = await scepticStep({ issue: 929, scout, rep, exam: unsettled }, env.deps, {});
  assert.deepEqual(out, {
    attempt: 1, skipped: true, outcome: 'skipped', veto: false, reason: 'not_needed:no_fix_version', costUsd: 0,
    modelRequests: out.modelRequests, summary: 'skipped not_needed:no_fix_version',
  });
  assert.equal(env.count('runTirion:sceptic'), 0);
});

test('sceptic: skipped for a duplicate (the duplicate rule comes before the veto)', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  const out = await scepticStep({ issue: 929, scout, rep, exam: { ...exam, duplicateOf: 100 } }, env.deps, {});
  assert.equal(out.skipped, true);
  assert.equal(out.reason, 'not_needed:duplicate');
  assert.equal(env.count('runTirion:sceptic'), 0);
});

test('sceptic: the summary clips a long reason to 300 characters', async (t) => {
  const long = 'x'.repeat(400);
  const env = await setup(t, { sceptic: [{ veto: false, reason: long }] });
  const { scout, rep, exam } = await through(env);
  const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  assert.ok(out.summary.startsWith('no veto: x'));
  // Ambiguity (reported): "clipped to 300 characters" — the code keeps 300 and appends '…'; accept an optional marker.
  const clipped = out.summary.slice('no veto: '.length).replace(/…$/, '');
  assert.ok(clipped.length <= 300 && long.startsWith(clipped), `summary is ${out.summary.length} long`);
  assert.ok(out.summary.length < 'no veto: '.length + long.length);
});

test('sceptic: wiring bugs are TypeErrors', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  await assert.rejects(scepticStep({ issue: 0, scout, rep, exam }, env.deps, {}), TypeError);
  await assert.rejects(scepticStep({ issue: 929, scout, rep, exam: null }, env.deps, {}), TypeError);
  await assert.rejects(scepticStep({ issue: 929, scout, rep, exam: { ...exam, attempt: 2 } }, env.deps, {}), TypeError);
  await assert.rejects(scepticStep({ issue: 929, scout, rep: { ...rep, attempt: 0 }, exam }, env.deps, {}), TypeError);
});

// ---------------------------------------------------------------------------
// judgeStep (pure inputs)
// ---------------------------------------------------------------------------

const repro = (attempt, version, outcome) => ({
  kind: 'repro', attempt, version, outcome, reason: 'r', tz: 'UTC', tzOffsetMinutes: 0, tests: { passed: 0, failed: 1, skipped: 0 }, failures: [],
});
const repOf = (attempt, extra = {}) => ({
  outcome: 'written', attempt, retryReason: null, proofFile: `C:\\p\\issue-929-attempt-${attempt}.test.cjs`, proofSha256: 'a'.repeat(64),
  tirionOutcome: 'written', reason: null, costUsd: 0.2, modelRequests: 3, summary: 's', ...extra,
});
const checkOf = (attempt, ok = true, latest = repro(attempt, LATEST, 'failed_assertion')) => ({
  ok, attempt, reasons: ok ? [] : ['expected_not_in_issue'], latest, checked: [], summary: 's',
});
const examOf = (attempt, extra = {}) => ({
  attempt, reported: repro(attempt, REPORTED, 'failed_assertion'), latest: repro(attempt, LATEST, 'failed_assertion'),
  fixVersion: null, fixSearch: null, duplicateOf: null, commit: null, failingLine: null, level: 'version', notes: [], summary: 's', ...extra,
});
const scepticOf = (attempt, veto = false, reason = 'Faithful.') => ({
  attempt, skipped: false, outcome: 'ok', veto, reason, costUsd: 0.05, modelRequests: 1, summary: 's',
});

async function judgeEnv(t) {
  return (await setup(t)).deps;
}

test('judge: still_broken on attempt 1 is final; runs and cost', async (t) => {
  const deps = await judgeEnv(t);
  const rep = repOf(1);
  const exam = examOf(1);
  const out = await judgeStep({ issue: 929, rep, check: checkOf(1), exam, sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.retry, false);
  assert.equal(out.final, true);
  assert.equal(out.verdict, 'still_broken');
  assert.equal(out.reason, 'fails_today');
  assert.equal(out.fixVersion, null);
  assert.equal(out.duplicateOf, null);
  assert.equal(out.proofFile, rep.proofFile);
  assert.ok(Math.abs(out.totalCostUsd - 0.25) < 1e-9);
  assert.deepEqual(out.runs, [
    { kind: 'attempt', attempt: 1, proof: 'written', reason: 'fails_today', retry: false, sceptic: { skipped: false, veto: false, reason: 'Faithful.' } },
    exam.reported,
    exam.latest,
  ]);
  assert.equal(out.summary, 'still_broken fails_today');
  plain(out);
});

test('judge: a veto on attempt 1 sends it back', async (t) => {
  const deps = await judgeEnv(t);
  const out = await judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.verdict, null);
  assert.equal(out.reason, 'sceptic_veto:Made up.');
  assert.equal(out.summary, 'retry sceptic_veto:Made up.');
});

test('judge: a veto on attempt 2 is final could_not_reproduce; runs and cost accumulate', async (t) => {
  const deps = await judgeEnv(t);
  const prev = await judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  const out = await judgeStep({
    issue: 929, rep: repOf(2), check: checkOf(2), exam: examOf(2), sceptic: scepticOf(2, true, 'Expected value is made up.'), prev,
  }, deps);
  assert.equal(out.attempt, 2);
  assert.equal(out.final, true);
  assert.equal(out.retry, false);
  assert.equal(out.verdict, 'could_not_reproduce');
  assert.equal(out.reason, 'sceptic_veto:Expected value is made up.');
  assert.ok(Math.abs(out.totalCostUsd - 0.5) < 1e-9, String(out.totalCostUsd));
  assert.deepEqual(out.runs.slice(0, prev.runs.length), prev.runs);
  assert.equal(out.runs[prev.runs.length].kind, 'attempt');
  assert.equal(out.runs[prev.runs.length].attempt, 2);
});

test('judge: a weak test is unsettled (retry on attempt 1) and records check_test\'s latest run', async (t) => {
  const deps = await judgeEnv(t);
  const check = checkOf(1, false);
  const out = await judgeStep({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.verdict, null);
  assert.equal(out.reason, 'weak_test:expected_not_in_issue');
  assert.deepEqual(out.runs, [
    { kind: 'attempt', attempt: 1, proof: 'written', reason: 'weak_test:expected_not_in_issue', retry: true, sceptic: null },
    check.latest,
  ]);
  assert.ok(Math.abs(out.totalCostUsd - 0.2) < 1e-9);
});

test('judge: no proof is unsettled; on attempt 2 the last pass\'s stale outputs are ignored', async (t) => {
  const deps = await judgeEnv(t);
  const first = await judgeStep({ issue: 929, rep: repOf(1, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(first.retry, true);
  assert.equal(first.reason, 'no_proof:exit_143');
  assert.deepEqual(first.runs, [{ kind: 'attempt', attempt: 1, proof: 'no_proof', reason: 'no_proof:exit_143', retry: true, sceptic: null }]);

  // Attempt 2 fails to write; check/exam/sceptic left in the state are attempt 1's and must not count.
  const out = await judgeStep({
    issue: 929, rep: repOf(2, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }),
    check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1), prev: first,
  }, deps);
  assert.equal(out.final, true);
  assert.equal(out.verdict, 'could_not_reproduce');
  assert.equal(out.reason, 'no_proof:exit_143');
  assert.ok(Math.abs(out.totalCostUsd - 0.4) < 1e-9, String(out.totalCostUsd));
  assert.equal(out.runs.length, 2);
  assert.equal(out.runs[1].sceptic, null);
});

test('judge: already_fixed carries fixVersion and a fix_search run', async (t) => {
  const deps = await judgeEnv(t);
  const fixSearch = { outcome: 'found', lastBad: '1.10.4', firstGood: '1.10.5', probes: [{ version: '1.10.4', outcome: 'failed_assertion', saved: false }] };
  const exam = examOf(1, { latest: repro(1, LATEST, 'passed'), fixVersion: '1.10.5', fixSearch });
  const out = await judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1, true, exam.latest), exam, sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(out.verdict, 'already_fixed');
  assert.equal(out.reason, 'fixed_by_version');
  assert.equal(out.fixVersion, '1.10.5');
  assert.deepEqual(out.runs.at(-1), { kind: 'fix_search', attempt: 1, ...fixSearch });
});

test('judge: a skipped sceptic costs nothing and an unsettled final reason comes from decideVerdict', async (t) => {
  const deps = await judgeEnv(t);
  const exam = examOf(2, { latest: repro(2, LATEST, 'passed'), reported: repro(2, REPORTED, 'passed') });
  const sceptic = { attempt: 2, skipped: true, outcome: 'skipped', veto: false, reason: 'not_needed:passes_on_both', costUsd: 0, modelRequests: null, summary: 's' };
  const out = await judgeStep({ issue: 929, rep: repOf(2), check: checkOf(2, true, exam.latest), exam, sceptic, prev: null }, deps);
  assert.equal(out.verdict, 'could_not_reproduce');
  assert.equal(out.reason, 'passes_on_both');
  assert.ok(Math.abs(out.totalCostUsd - 0.2) < 1e-9);
  assert.deepEqual(out.runs[0].sceptic, { skipped: true, veto: false, reason: 'not_needed:passes_on_both' });
});

test('judge: wiring bugs are TypeErrors', async (t) => {
  const deps = await judgeEnv(t);
  await assert.rejects(judgeStep({ issue: 0, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1), prev: null }, deps), TypeError);
  await assert.rejects(judgeStep({ issue: 929, rep: repOf(0), check: null, exam: null, sceptic: null, prev: null }, deps), TypeError);
  await assert.rejects(judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1), exam: null, sceptic: null, prev: null }, deps), TypeError);
});

test('judge: a test that passed check_test with this attempt\'s Sceptic output missing is a TypeError, never "no veto"', async (t) => {
  const deps = await judgeEnv(t);
  const message = 'sceptic is missing for a test that passed check_test';
  await assert.rejects(
    judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: null, prev: null }, deps),
    (error) => error instanceof TypeError && error.message.includes(message),
  );
  await assert.rejects(
    judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: undefined, prev: null }, deps),
    (error) => error instanceof TypeError && error.message.includes(message),
  );
});

test('judge: a Sceptic output from another attempt counts as missing (TypeError)', async (t) => {
  const deps = await judgeEnv(t);
  const prev = await judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(prev.retry, true);
  // Attempt 2 passed check_test and the Examiner ran, but the Sceptic output left in the state is attempt 1's.
  await assert.rejects(
    judgeStep({ issue: 929, rep: repOf(2), check: checkOf(2), exam: examOf(2), sceptic: scepticOf(1), prev }, deps),
    (error) => error instanceof TypeError && error.message.includes('sceptic is missing for a test that passed check_test'),
  );
});

// ---------- judgeStep: notFound ----------

test('judge: the contract example (#1137): notFound holds the values check_test did not find', async (t) => {
  const deps = await judgeEnv(t);
  const check = {
    ...checkOf(1, false),
    reasons: ['expected_not_in_issue'],
    checked: [{ method: 'equal', value: '37 months', found: false }, { method: 'equal', value: 37, found: true }],
  };
  const out = await judgeStep({ issue: 1137, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.retry, true);
  assert.equal(out.reason, 'weak_test:expected_not_in_issue');
  assert.deepEqual(out.notFound, ['37 months']);
  plain(out);
});

test('judge: notFound is distinct, in order, strings and finite numbers only', async (t) => {
  const deps = await judgeEnv(t);
  const check = {
    ...checkOf(1, false),
    reasons: ['crashed_latest:load_error', 'expected_not_in_issue'],
    checked: [
      { method: 'equal', value: 'b', found: false },
      { method: 'equal', value: 3, found: false },
      { method: 'equal', value: 'kept', found: true },
      { method: 'equal', value: 'b', found: false },
      { method: 'strictEqual', value: 'a', found: false },
      { method: 'equal', value: 3, found: false },
      { method: 'equal', value: Number.NaN, found: false },
      { method: 'equal', value: null, found: false },
      { method: 'equal', value: Infinity, found: false },
      { method: 'equal', value: 0, found: false },
    ],
  };
  const out = await judgeStep({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(out.notFound, ['b', 3, 'a', 0]);
});

test('judge: notFound is [] when expected_not_in_issue is not among the weak reasons', async (t) => {
  const deps = await judgeEnv(t);
  const check = {
    ...checkOf(1, false),
    reasons: ['unsafe_proof:require_not_allowed'],
    checked: [{ method: 'equal', value: 'x', found: false }],
  };
  const out = await judgeStep({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.retry, true);
  assert.deepEqual(out.notFound, []);
});

test('judge: notFound is [] for a weak test whose checked values were all found', async (t) => {
  const deps = await judgeEnv(t);
  const check = { ...checkOf(1, false), checked: [{ method: 'equal', value: 37, found: true }] };
  const out = await judgeStep({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(out.notFound, []);
});

test('judge: notFound is [] when check_test was ok, for a final verdict, a veto and no proof', async (t) => {
  const deps = await judgeEnv(t);
  const okCheck = { ...checkOf(1), checked: [{ method: 'equal', value: 'x', found: false }] };
  const final = await judgeStep({ issue: 929, rep: repOf(1), check: okCheck, exam: examOf(1), sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(final.final, true);
  assert.deepEqual(final.notFound, []);
  const veto = await judgeStep({ issue: 929, rep: repOf(1), check: okCheck, exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(veto.retry, true);
  assert.deepEqual(veto.notFound, []);
  const noProof = await judgeStep({ issue: 929, rep: repOf(1, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: null, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(noProof.notFound, []);
});

test('judge: a stale check_test of the last attempt gives no notFound', async (t) => {
  const deps = await judgeEnv(t);
  const staleCheck = { ...checkOf(1, false), checked: [{ method: 'equal', value: '37 months', found: false }] };
  const first = await judgeStep({ issue: 929, rep: repOf(1), check: staleCheck, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(first.notFound, ['37 months']);
  const out = await judgeStep({
    issue: 929, rep: repOf(2, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: staleCheck, exam: null, sceptic: null, prev: first,
  }, deps);
  assert.equal(out.final, true);
  assert.deepEqual(out.notFound, []);
});

test('judge: a weak test needs no Sceptic output (no TypeError)', async (t) => {
  const deps = await judgeEnv(t);
  const out = await judgeStep({ issue: 929, rep: repOf(1), check: checkOf(1, false), exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.final, false);
});

// ---------------------------------------------------------------------------
// clerkStep
// ---------------------------------------------------------------------------

test('clerk: a not-checked issue is recorded with no verdict', async (t) => {
  const env = await setup(t, { issues: { 1: featureIssue(1) } });
  const scout = await scoutStep({ issue: 1 }, env.deps);
  const out = await clerkStep({ issue: 1, scout, judge: null }, env.deps);
  assert.equal(out.outcome, 'not_checked');
  assert.equal(out.issue, 1);
  assert.equal(out.verdict, null);
  assert.equal(out.reason, 'not_checked:dropped:feature_request');
  assert.equal(out.proofFile, null);
  assert.equal(out.totalCostUsd, 0);
  assert.ok(out.summary.startsWith('not_checked '), out.summary);
  assert.ok(out.summary.includes('dropped:feature_request'));
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 1 });
  assert.equal(record.title, featureIssue(1).title);
  assert.equal(record.verdict, null);
  assert.equal(record.reason, 'not_checked:dropped:feature_request');
  assert.equal(record.tz, 'UTC');
  assert.deepEqual(record.versions, { reported: null, latest: LATEST, fix: null });
  assert.deepEqual(record.runs, []);
  assert.equal(record.costUsd, 0);
  assert.equal(record.updatedAt, new Date(NOW).toISOString());
});

test("clerk: an unavailable issue gets title ''", async (t) => {
  const env = await setup(t, { issues: { 5: null } });
  const scout = await scoutStep({ issue: 5 }, env.deps);
  const out = await clerkStep({ issue: 5, scout, judge: null }, env.deps);
  assert.equal(out.reason, 'not_checked:issue_unavailable:not_found');
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 5 });
  assert.equal(record.title, '');
  assert.deepEqual(record.versions, { reported: null, latest: null, fix: null });
});

test('clerk: a final verdict saves the proof and writes the record; a rerun rewrites the same record', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = {
    attempt: 1, retry: false, final: true, verdict: 'already_fixed', reason: 'fixed_by_version', fixVersion: '1.10.5', duplicateOf: null,
    proofFile: rep.proofFile, totalCostUsd: 0.31, runs: [{ kind: 'attempt', attempt: 1 }], summary: 's',
  };
  const out = await clerkStep({ issue: 929, scout, judge }, env.deps);
  assert.deepEqual(out, {
    outcome: 'recorded', issue: 929, verdict: 'already_fixed', reason: 'fixed_by_version', proofFile: 'proofs/929.test.cjs',
    totalCostUsd: 0.31, summary: 'recorded already_fixed fixed_by_version',
  });
  assert.equal(await readFile(path.join(env.root, 'proofs', '929.test.cjs'), 'utf8'), proofSource('good'));
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
  assert.equal(record.title, bugIssue(929).title);
  assert.equal(record.verdict, 'already_fixed');
  assert.equal(record.reason, 'fixed_by_version');
  assert.equal(record.proofFile, 'proofs/929.test.cjs');
  assert.equal(record.tz, 'UTC');
  assert.deepEqual(record.versions, { reported: REPORTED, latest: LATEST, fix: '1.10.5' });
  assert.deepEqual(record.runs, [{ kind: 'attempt', attempt: 1 }, { kind: 'level', level: 'version', note: VERSION_LEVEL_NOTE }]);
  assert.equal(record.commit, null);
  assert.equal(record.failingLine, null);
  assert.equal(record.duplicateOf, null);
  assert.equal(record.costUsd, 0.31);
  const write = env.calls.writeRecord[0];
  assert.equal(write.dir, env.config.ledgerDir);

  await clerkStep({ issue: 929, scout, judge }, env.deps);
  assert.deepEqual(readdirSync(env.config.ledgerDir), ['929.json']);
});

test('clerk: no proof file → proofFile null and nothing saved', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const judge = {
    attempt: 2, retry: false, final: true, verdict: 'could_not_reproduce', reason: 'no_proof:exit_143', fixVersion: null,
    duplicateOf: null, proofFile: null, totalCostUsd: 0.4, runs: [], summary: 's',
  };
  const out = await clerkStep({ issue: 929, scout, judge }, env.deps);
  assert.equal(out.proofFile, null);
  assert.equal(existsSync(path.join(env.root, 'proofs', '929.test.cjs')), false);
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
  assert.equal(record.proofFile, null);
  assert.equal(record.verdict, 'could_not_reproduce');
});

test('clerk: wiring bugs are TypeErrors', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await assert.rejects(clerkStep({ issue: 0, scout, judge: null }, env.deps), TypeError);
  await assert.rejects(clerkStep({ issue: 929, scout: null, judge: null }, env.deps), TypeError);
  await assert.rejects(clerkStep({ issue: 929, scout, judge: null }, env.deps), TypeError);
  await assert.rejects(clerkStep({ issue: 929, scout, judge: { attempt: 1, retry: true, final: false, verdict: null, reason: 'x', runs: [] } }, env.deps), TypeError);
  assert.equal(env.count('writeRecord'), 0);
});
