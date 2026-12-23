// Black-box tests of src/workflow/steps.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  MAX_ATTEMPTS, SCEPTIC_TRIES, DEFAULT_FORK_DIR, STEP_IDS, VERSION_LEVEL_NOTE, REAL_STEP_TOOLS,
  savedProofPath, nightProofPath, checkStepConfig, createStepDeps, scoutStep, reproducerStep, checkTestStep, probeFilePath,
  examinerStep, scepticStep, judgeStep, clerkStep, openPrStep, sonarGateStep, publishStep, proofLintFindings, clip,
} from '../../src/workflow/steps.js';
import { runZones } from '../../src/tools/issue_zones.js';
import { buildPrBody } from '../../src/tools/open_pr.js';
import { hooksConfigFor, refusalsFileFor } from '../../src/tools/hook_guard.js';
import { FORK_REPO } from '../../src/tools/github_api.js';
import { FORK_PROJECT_KEY } from '../../src/tools/sonar_api.js';
import { compareVersions } from '../../src/tools/versions.js';
import { DEFAULT_WORK_ROOT, PROJECT_ROOT } from '../../src/tools/worktree.js';
import { SCEPTIC_SCHEMA, buildScepticPrompt } from '../../src/agents/sceptic.js';
import { describeRetryReason } from '../../src/agents/reproducer.js';
import { sessionIdFor } from '../../src/tools/run_tirion.js';
import { readRecord, writeRecord } from '../../src/tools/ledger.js';
import {
  REPORTED, LATEST, NOW, NIGHT_ID, HEAD_SHA, GATE_CONFIG, GOOD_EXPECTED, WEAK_EXPECTED, bugIssue, featureIssue, proofSource, makeRun, makeTools,
  tempRoot, baseConfig,
} from '../fixtures/workflow/fakes.js';
import { lessonsFileFor, saveLessons } from '../../src/tools/lessons.js';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const plain = (value) => assert.deepEqual(JSON.parse(JSON.stringify(value)), value);

async function setup(t, scenario = {}, configExtra = {}) {
  const root = await tempRoot(t);
  const fake = makeTools(scenario);
  const config = baseConfig(root, configExtra);
  const deps = createStepDeps({ config, tools: fake.tools, now: () => NOW });
  return { root, rawConfig: config, config: deps.config, deps, ...fake };
}

/** A step environment with the gate on (both tokens given); depsExtra adds chainHead, sleep, run to createStepDeps. */
async function gateEnv(t, scenario = {}, configExtra = {}, depsExtra = {}) {
  const root = await tempRoot(t);
  const fake = makeTools(scenario);
  const config = baseConfig(root, { ...GATE_CONFIG, ...configExtra });
  const deps = createStepDeps({ config, tools: fake.tools, now: () => NOW, ...depsExtra });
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
  assert.equal(SCEPTIC_TRIES, 2);
  for (const name of ['checkFormatPlugin', 'closeStalePr', 'recallLesson']) assert.equal(typeof REAL_STEP_TOOLS[name], 'function', name);
  assert.deepEqual([...STEP_IDS], [
    'scout', 'reproducer', 'check_test', 'open_pr', 'sonar_gate', 'examiner', 'sceptic', 'judge', 'publish', 'clerk',
  ]);
  assert.ok(Object.isFrozen(STEP_IDS));
  assert.ok(Object.isFrozen(REAL_STEP_TOOLS));
  assert.equal(VERSION_LEVEL_NOTE, 'version level: npm run bisect has not looked for the fixing commit yet');
  for (const name of ['groupDuplicates', 'listRecords']) assert.ok(!(name in REAL_STEP_TOOLS), `${name} is no step tool`);
  assert.equal(DEFAULT_FORK_DIR, path.resolve(PROJECT_ROOT, '..', 'dayjs-nightshift'));
  assert.ok(path.isAbsolute(DEFAULT_FORK_DIR));
  assert.equal(path.basename(DEFAULT_FORK_DIR), 'dayjs-nightshift');
  assert.equal(path.dirname(DEFAULT_FORK_DIR), path.dirname(PROJECT_ROOT));
  for (const fn of Object.values(REAL_STEP_TOOLS)) assert.equal(typeof fn, 'function');
});

test('clip: one line, trimmed, cut to max characters plus an ellipsis', () => {
  assert.equal(clip('a\n b'), 'a b');
  assert.equal(clip('  a \t b\r\n'), 'a b');
  assert.equal(clip(null), '');
  assert.equal(clip(undefined), '');
  assert.equal(clip('x'.repeat(300)), 'x'.repeat(300));
  assert.equal(clip('x'.repeat(301)), `${'x'.repeat(300)}…`);
  assert.equal(clip('abcdef', 3), 'abc…');
  assert.equal(clip('abc', 3), 'abc');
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
  assert.equal(out.gate, false);
  assert.equal(out.sonarToken, undefined);
  assert.equal(out.forkRepo, FORK_REPO);
  assert.equal(out.sonarProjectKey, FORK_PROJECT_KEY);
  assert.equal(out.gateTimeoutMs, 480000);
  assert.equal(out.gateIntervalMs, 30000);
  assert.equal(out.mergeTimeoutMs, 600000);
  assert.equal(out.guardHook, false);
  assert.equal(out.nodeExe, process.execPath);
  assert.equal(out.ledgerRoot, path.join(input.root, 'runs', 'ledger'));
  assert.equal(out.ledgerDir, path.join(input.root, 'runs', 'ledger', 'night-2026-12-21'));
  assert.equal(out.cacheDir, path.join(input.root, '.cache'));
  assert.equal(out.proofsDir, path.join(input.root, 'proofs'));
});

test('checkStepConfig: each night has its own ledgerDir under the same ledgerRoot', () => {
  const one = checkStepConfig(minimal());
  const two = checkStepConfig({ ...minimal(), nightId: 'trial-1' });
  assert.equal(two.ledgerRoot, one.ledgerRoot);
  assert.equal(two.ledgerDir, path.join(one.ledgerRoot, 'trial-1'));
  assert.notEqual(two.ledgerDir, one.ledgerDir);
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

test('checkStepConfig keeps the given gate settings', () => {
  const nodeExe = path.resolve('C:\\node\\node.exe');
  const out = checkStepConfig({
    ...minimal(), gate: true, token: 'gh', sonarToken: 'sq', forkRepo: 'me/dayjs-fork', sonarProjectKey: 'me_dayjs-fork',
    gateTimeoutMs: 5000, gateIntervalMs: 100, mergeTimeoutMs: 7000, guardHook: true, nodeExe,
  });
  assert.equal(out.gate, true);
  assert.equal(out.token, 'gh');
  assert.equal(out.sonarToken, 'sq');
  assert.equal(out.forkRepo, 'me/dayjs-fork');
  assert.equal(out.sonarProjectKey, 'me_dayjs-fork');
  assert.equal(out.gateTimeoutMs, 5000);
  assert.equal(out.gateIntervalMs, 100);
  assert.equal(out.mergeTimeoutMs, 7000);
  assert.equal(out.guardHook, true);
  assert.equal(out.nodeExe, nodeExe);
});

test('checkStepConfig: a gate needs both GITHUB_TOKEN and SONAR_TOKEN, non-empty', () => {
  const message = 'gate needs GITHUB_TOKEN and SONAR_TOKEN';
  for (const patch of [
    { gate: true }, { gate: true, token: 'gh' }, { gate: true, sonarToken: 'sq' },
    { gate: true, token: '', sonarToken: 'sq' }, { gate: true, token: 'gh', sonarToken: '' },
  ]) {
    assert.throws(() => checkStepConfig({ ...minimal(), ...patch }), { name: 'TypeError', message }, JSON.stringify(patch));
  }
  assert.equal(checkStepConfig({ ...minimal(), gate: true, token: 'gh', sonarToken: 'sq' }).gate, true);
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
  ['gate not a boolean', { gate: 'yes' }],
  ['gate 1', { gate: 1 }],
  ['guardHook not a boolean', { guardHook: 'yes' }],
  ['guardHook 0', { guardHook: 0 }],
  ['gateTimeoutMs 0', { gateTimeoutMs: 0 }],
  ['gateTimeoutMs 1.5', { gateTimeoutMs: 1.5 }],
  ['gateIntervalMs -1', { gateIntervalMs: -1 }],
  ['gateIntervalMs string', { gateIntervalMs: '30000' }],
  ['mergeTimeoutMs 0', { mergeTimeoutMs: 0 }],
  ['mergeTimeoutMs NaN', { mergeTimeoutMs: NaN }],
  ['nodeExe relative', { nodeExe: 'node' }],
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
  assert.equal(deps.config.ledgerRoot, path.join(minimal().root, 'runs', 'ledger'));
  assert.equal(deps.config.ledgerDir, path.join(minimal().root, 'runs', 'ledger', 'night-2026-12-21'));
});

test('createStepDeps keeps now and run', () => {
  const now = () => 5;
  const run = async () => ({});
  const deps = createStepDeps({ config: minimal(), now, run });
  assert.equal(deps.now, now);
  assert.equal(deps.run, run);
});

test('createStepDeps: chainHead defaults to a function giving null; sleep to undefined; given ones are kept', () => {
  const plainDeps = createStepDeps({ config: minimal() });
  assert.equal(typeof plainDeps.chainHead, 'function');
  assert.equal(plainDeps.chainHead(), null);
  assert.equal(plainDeps.sleep, undefined);
  const chainHead = () => ({ index: 3, hash: 'ab' });
  const sleep = async () => {};
  const given = createStepDeps({ config: minimal(), chainHead, sleep });
  assert.equal(given.chainHead, chainHead);
  assert.equal(given.sleep, sleep);
});

test('createStepDeps throws TypeError for bad input', () => {
  assert.throws(() => createStepDeps({ config: minimal(), chainHead: 5 }), TypeError);
  assert.throws(() => createStepDeps({ config: minimal(), sleep: 'x' }), TypeError);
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
    zones: ['UTC'],
    lesson: null,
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

const zoneIssue = (number, zones) => {
  const issue = bugIssue(number);
  return { ...issue, body: `${issue.body}\n${zones.map((z) => `dayjs.tz('2020-03-08', '${z}')`).join('\n')}` };
};

test('scout: zones are the zones the issue writes by name, then tz last', async (t) => {
  const issue = zoneIssue(929, ['America/New_York']);
  const env = await setup(t, { issues: { 929: issue } });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.equal(out.outcome, 'ready');
  assert.deepEqual(out.zones, ['America/New_York', 'UTC']);
  assert.deepEqual(out.zones, runZones({ base: 'UTC', text: `${issue.title}\n${issue.body}` }));
  assert.equal(out.tz, 'UTC');
  assert.equal(out.summary, `ready ${REPORTED} (issue_text), latest ${LATEST}, zones America/New_York,UTC`);
  plain(out);
});

test('scout: the configured tz is the last zone', async (t) => {
  const env = await setup(t, { issues: { 929: zoneIssue(929, ['America/New_York']) } }, { tz: 'Asia/Tokyo' });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.equal(out.zones[out.zones.length - 1], 'Asia/Tokyo');
  assert.ok(out.zones.includes('America/New_York'));
});

test('scout: at most 3 named zones precede tz', async (t) => {
  const zones = ['America/New_York', 'Asia/Tokyo', 'Europe/London', 'Australia/Sydney', 'Asia/Kolkata'];
  const env = await setup(t, { issues: { 929: zoneIssue(929, zones) } });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.equal(out.zones[out.zones.length - 1], 'UTC');
  assert.ok(out.zones.length <= 4, out.zones.join(','));
  assert.ok(out.zones.length >= 2, out.zones.join(','));
  assert.equal(new Set(out.zones).size, out.zones.length);
});

test('scout: an offset written after UTC or GMT is a zone too, after the named ones', async (t) => {
  const offset = { ...bugIssue(929), body: `${bugIssue(929).body}\nTime zone: UTC +3` };
  const out = await scoutStep({ issue: 929 }, (await setup(t, { issues: { 929: offset } })).deps);
  assert.deepEqual(out.zones, ['Etc/GMT-3', 'UTC']);
  assert.equal(out.summary, `ready ${REPORTED} (issue_text), latest ${LATEST}, zones Etc/GMT-3,UTC`);
  const both = { ...offset, body: `${offset.body}\ndayjs.tz('2020-03-08', 'Europe/Dublin')` };
  const named = await scoutStep({ issue: 929 }, (await setup(t, { issues: { 929: both } })).deps);
  assert.deepEqual(named.zones, ['Europe/Dublin', 'Etc/GMT-3', 'UTC']);
  plain(named);
});

test('scout: an issue that names no zone has just [tz]', async (t) => {
  const env = await setup(t, {}, { tz: 'Europe/London' });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.deepEqual(out.zones, ['Europe/London']);
  assert.ok(!out.summary.includes('zones'), out.summary);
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
    assert.deepEqual(out.zones, ['UTC'], 'the zones of an unavailable issue are [tz]');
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

const EARLIER = 'night-2026-12-19';
const EARLIER_PROOF = `runs/proofs/${EARLIER}/929.test.cjs`;
const lessonOf = (extra = {}) => ({ nightId: EARLIER, reason: 'passes_on_both', attempts: ['weak_test:fork_lint', 'passes_on_both'], proofFile: null, ...extra });

/** Writes text at <root>/<relative>, its folders created. */
async function put(root, relative, text) {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

test('scout: a ready issue carries the lesson of the earlier night and the start of its test', async (t) => {
  const env = await setup(t, { recallLesson: async () => lessonOf({ proofFile: EARLIER_PROOF }) });
  await put(env.root, EARLIER_PROOF, 'x'.repeat(4000) + 'y'.repeat(50));
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.deepEqual(out.lesson, {
    nightId: EARLIER, reason: 'passes_on_both', attempts: ['weak_test:fork_lint', 'passes_on_both'], earlierTest: 'x'.repeat(4000),
  });
  assert.equal(out.summary, `ready ${REPORTED} (issue_text), latest ${LATEST}, recheck of ${EARLIER}`);
  plain(out);
  const call = env.calls.recallLesson[0];
  assert.deepEqual([call.file, call.issue, call.notFrom, call.now], [lessonsFileFor(env.root), 929, NIGHT_ID, env.deps.now]);
});

test('scout: the recheck comes after the zones in the summary', async (t) => {
  const env = await setup(t, { issues: { 929: zoneIssue(929, ['America/New_York']) }, recallLesson: async () => lessonOf() });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.equal(out.summary, `ready ${REPORTED} (issue_text), latest ${LATEST}, zones America/New_York,UTC, recheck of ${EARLIER}`);
});

for (const [name, proofFile] of [
  ['outside runs/proofs', 'eval/929.test.cjs'],
  ['climbing out of runs/proofs', 'runs/proofs/../../eval/929.test.cjs'],
  ['in a folder that only starts like runs/proofs', 'runs/proofs-old/929.test.cjs'],
]) {
  test(`scout: a proofFile ${name} is not read`, async (t) => {
    const env = await setup(t, { recallLesson: async () => lessonOf({ proofFile }) });
    await put(env.root, proofFile, 'secret text');
    const out = await scoutStep({ issue: 929 }, env.deps);
    assert.equal(out.lesson.earlierTest, null);
    assert.ok(!JSON.stringify(out).includes('secret text'));
  });
}

test('scout: an absolute proofFile outside the root is not read', async (t) => {
  const other = await tempRoot(t);
  await put(other, 'x.test.cjs', 'secret text');
  const env = await setup(t, { recallLesson: async () => lessonOf({ proofFile: path.join(other, 'x.test.cjs') }) });
  assert.equal((await scoutStep({ issue: 929 }, env.deps)).lesson.earlierTest, null);
});

test('scout: no proofFile, or one that does not exist, gives earlierTest null', async (t) => {
  for (const proofFile of [null, EARLIER_PROOF]) {
    const env = await setup(t, { recallLesson: async () => lessonOf({ proofFile }) });
    const out = await scoutStep({ issue: 929 }, env.deps);
    assert.equal(out.lesson.nightId, EARLIER);
    assert.equal(out.lesson.earlierTest, null);
  }
});

test('scout: a broken memory never stops an issue', async (t) => {
  const env = await setup(t, { recallLesson: async () => { throw new Error('file is not a database'); } });
  const out = await scoutStep({ issue: 929 }, env.deps);
  assert.equal(out.outcome, 'ready');
  assert.equal(out.lesson, null);
  assert.equal(out.summary, `ready ${REPORTED} (issue_text), latest ${LATEST}, lesson unreadable`);
});

test('scout: an issue that is not checked has lesson null', async (t) => {
  const env = await setup(t, { issues: { 1: featureIssue(1), 5: null }, recallLesson: async () => lessonOf() });
  for (const issue of [1, 5]) {
    const out = await scoutStep({ issue }, env.deps);
    assert.equal(out.outcome, 'not_checked');
    assert.equal(out.lesson, null);
    assert.ok(!out.summary.includes('recheck'), out.summary);
  }
});

test('scout: with the real memory, an earlier night\'s lesson is recalled and the night\'s own is not', async (t) => {
  const env = await setup(t);
  const save = (nightId) => saveLessons({
    file: lessonsFileFor(env.root), nightId, exclude: [], now: () => NOW,
    records: [{ issue: 929, verdict: 'could_not_reproduce', reason: `from ${nightId}`, runs: [], proofFile: null }],
  });
  await save(NIGHT_ID);
  assert.equal((await scoutStep({ issue: 929 }, env.deps)).lesson, null);
  await save(EARLIER);
  assert.deepEqual((await scoutStep({ issue: 929 }, env.deps)).lesson, { nightId: EARLIER, reason: `from ${EARLIER}`, attempts: [], earlierTest: null });
});

test('reproducer: the scout\'s lesson goes to buildReproducerPrompt; null when the scout has none', async (t) => {
  const env = await setup(t, { recallLesson: async () => lessonOf() });
  const { scout } = await through(env, 'reproducer');
  assert.deepEqual(env.calls.buildReproducerPrompt[0].lesson, scout.lesson);
  assert.ok(env.calls.runTirion[0].prompt.includes('<earlier_attempts>'));
  const without = await setup(t);
  const old = await scoutStep({ issue: 929 }, without.deps);
  delete old.lesson;
  await reproducerStep({ issue: 929, scout: old, judge: null }, without.deps, {});
  assert.equal(without.calls.buildReproducerPrompt[0].lesson, null);
});

test('clerk: recheckOf is the lesson\'s night, and null without a lesson', async (t) => {
  for (const [recallLesson, expected] of [[async () => lessonOf(), EARLIER], [async () => null, null]]) {
    const env = await setup(t, { recallLesson });
    const { scout, rep } = await through(env, 'reproducer');
    await clerkStep({ issue: 929, scout, judge: finalJudge(rep) }, env.deps);
    const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
    assert.equal(record.recheckOf, expected);
    assert.equal(record.nightId, NIGHT_ID);
  }
  const env = await setup(t, { issues: { 1: featureIssue(1) } });
  await clerkStep({ issue: 1, scout: await scoutStep({ issue: 1 }, env.deps), judge: null }, env.deps);
  assert.equal((await readRecord({ dir: env.config.ledgerDir, issue: 1 })).recheckOf, null);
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
  const proofFile = path.join(env.root, '.cache', 'proofs', 'issue-929-night-2026-12-20-attempt-1.test.cjs');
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
  assert.equal(rep.summary, 'written attempt 1 [requests 3]');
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
  assert.deepEqual(promptInput.zones, ['UTC']);
  assert.deepEqual(promptInput.notFoundValues, []);
  assert.deepEqual(promptInput.sonarFindings, []);
  assert.equal(call.hooksConfig, undefined, 'no hook without config.guardHook');
});

test('reproducer: the prompt gets the scout\'s zones, or [tz] when the scout has none', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout: { ...scout, zones: ['UTC', 'America/New_York'] }, judge: null }, env.deps, {});
  assert.deepEqual(env.calls.buildReproducerPrompt[0].zones, ['UTC', 'America/New_York']);
  const env2 = await setup(t, {}, { tz: 'Asia/Tokyo' });
  const scout2 = await scoutStep({ issue: 929 }, env2.deps);
  const { zones, ...withoutZones } = scout2;
  assert.ok(zones);
  await reproducerStep({ issue: 929, scout: withoutZones, judge: null }, env2.deps, {});
  assert.deepEqual(env2.calls.buildReproducerPrompt[0].zones, ['Asia/Tokyo']);
});

test('reproducer: with config.guardHook the Tirion call carries the hook_guard hooks config', async (t) => {
  const env = await setup(t, {}, { guardHook: true });
  await through(env, 'reproducer');
  const dir = path.join(env.config.workRoot, 'issue-929');
  const expected = hooksConfigFor({
    role: 'reproducer', issue: 929, worktree: dir, logFile: refusalsFileFor(env.root, NIGHT_ID),
    allowed: ['proof.test.cjs'], nodeExe: process.execPath,
  });
  assert.ok(expected);
  assert.deepEqual(env.calls.runTirion[0].hooksConfig, expected);
});

test('reproducer: a given nodeExe runs the hook', async (t) => {
  const nodeExe = path.resolve('C:\\node\\node.exe');
  const env = await setup(t, {}, { guardHook: true, nodeExe });
  await through(env, 'reproducer');
  const dir = path.join(env.config.workRoot, 'issue-929');
  assert.deepEqual(env.calls.runTirion[0].hooksConfig, hooksConfigFor({
    role: 'reproducer', issue: 929, worktree: dir, logFile: refusalsFileFor(env.root, NIGHT_ID),
    allowed: ['proof.test.cjs'], nodeExe,
  }));
});

test('reproducer: attempt 2 passes the judge\'s sonarFindings to the prompt; a non-array gives []', async (t) => {
  const findings = [{ rule: 'javascript:S2699', line: 3, message: 'Add at least one assertion to this test case.' }];
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = { attempt: 1, retry: true, final: false, reason: 'sonar_rejected:new_issues', sonarFindings: findings };
  const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.equal(rep.attempt, 2);
  assert.deepEqual(env.calls.buildReproducerPrompt[1].sonarFindings, findings);
  assert.equal(env.calls.buildReproducerPrompt[1].retryReason, 'sonar_rejected:new_issues');
  assert.deepEqual(env.calls.buildReproducerPrompt[1].notFoundValues, []);

  const env2 = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const scout2 = await scoutStep({ issue: 929 }, env2.deps);
  await reproducerStep({ issue: 929, scout: scout2, judge: null }, env2.deps, {});
  await reproducerStep({ issue: 929, scout: scout2, judge: { ...judge, sonarFindings: 'nope' } }, env2.deps, {});
  assert.deepEqual(env2.calls.buildReproducerPrompt[1].sonarFindings, []);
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
  assert.equal(rep.summary, 'no_proof attempt 1: boom [requests 2]', 'the requests Tirion reported are tagged');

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
  assert.equal(rep.proofFile, path.join(env.root, '.cache', 'proofs', 'issue-929-night-2026-12-20-attempt-2.test.cjs'));
  assert.equal(env.count('resetWorktree'), 1);
  assert.equal(env.calls.buildReproducerPrompt[1].retryReason, 'weak_test:expected_not_in_issue');
  assert.ok(env.calls.runTirion[1].prompt.includes(describeRetryReason('weak_test:expected_not_in_issue')));
  assert.equal(env.calls.runTirion[1].nightId, env.calls.runTirion[0].nightId, 'the same night on attempt 2');
  // The first attempt's proof survives the reset in the cache.
  assert.equal(await readFile(savedProofPath(path.join(env.root, '.cache'), 929, 'night-2026-12-20', 1), 'utf8'), proofSource('weak'));
});

test('savedProofPath: <cacheDir>/proofs/issue-<n>-<nightId>-attempt-<a>.test.cjs', () => {
  const cacheDir = path.resolve('C:\\r\\.cache');
  assert.equal(savedProofPath(cacheDir, 929, 'night-2026-12-21', 1),
    path.join(cacheDir, 'proofs', 'issue-929-night-2026-12-21-attempt-1.test.cjs'));
  assert.equal(savedProofPath(cacheDir, 5, 'n', 2), path.join(cacheDir, 'proofs', 'issue-5-n-attempt-2.test.cjs'));
  assert.notEqual(savedProofPath(cacheDir, 929, 'night-a', 1), savedProofPath(cacheDir, 929, 'night-b', 1));
});

test('savedProofPath: a bad issue, nightId or attempt is a TypeError', () => {
  const cacheDir = path.resolve('C:\\r\\.cache');
  for (const bad of [0, -1, 1.5, '929', null, undefined]) {
    assert.throws(() => savedProofPath(cacheDir, bad, 'night-1', 1), TypeError, `issue ${String(bad)}`);
  }
  for (const bad of ['a/b', '', '-x', 'night 1', 'x'.repeat(65)]) {
    assert.throws(() => savedProofPath(cacheDir, 929, bad, 1), { name: 'TypeError', message: `invalid nightId: ${bad}` }, bad);
  }
  for (const bad of [0, 3, 1.5, '1', null, undefined]) {
    assert.throws(() => savedProofPath(cacheDir, 929, 'night-1', bad), TypeError, `attempt ${String(bad)}`);
  }
});

test('reproducer: a proof saved for the same issue, night and attempt is reused without a worktree or Tirion call', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const first = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  assert.equal(first.outcome, 'written');
  assert.equal(env.count('prepareWorktree'), 1);
  assert.equal(env.count('runTirion'), 1);
  const again = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  assert.equal(again.outcome, 'written');
  assert.equal(again.attempt, 1);
  assert.equal(again.tirionOutcome, 'reused');
  assert.equal(again.costUsd, 0);
  assert.equal(again.modelRequests, null);
  assert.equal(again.summary, 'written attempt 1 (saved proof reused)');
  assert.equal(again.proofFile, first.proofFile);
  assert.equal(again.proofSha256, first.proofSha256);
  assert.equal(env.count('prepareWorktree'), 1, 'no new worktree call');
  assert.equal(env.count('resetWorktree'), 0);
  assert.equal(env.count('runTirion'), 1, 'no new Tirion call');
  plain(again);
});

test('reproducer: a proof saved by another night is not reused', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await mkdir(path.join(env.root, '.cache', 'proofs'), { recursive: true });
  await writeFile(savedProofPath(path.join(env.root, '.cache'), 929, 'night-2026-12-19', 1), proofSource('weak'));
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  assert.equal(env.count('runTirion'), 1, 'Tirion is called');
  assert.equal(rep.tirionOutcome, 'written');
  assert.equal(rep.summary.includes('saved proof reused'), false);
  assert.equal(await readFile(rep.proofFile, 'utf8'), proofSource('good'));
});

test('reproducer: a proof saved for attempt 1 is not reused by attempt 2', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = { attempt: 1, retry: true, final: false, reason: 'weak_test:expected_not_in_issue' };
  const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.equal(rep.attempt, 2);
  assert.equal(rep.tirionOutcome, 'written');
  assert.equal(env.count('runTirion'), 2);
  assert.equal(rep.summary.includes('saved proof reused'), false);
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

test('reproducer: attempt 2 passes a boolean in the judge\'s notFound on to the prompt', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'weak' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = { attempt: 1, retry: true, final: false, reason: 'weak_test:expected_not_in_issue', notFound: [true, 31] };
  await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.deepEqual(env.calls.buildReproducerPrompt[1].notFoundValues, [true, 31]);
  assert.ok(env.calls.runTirion[1].prompt.includes('An expected true or false counts only when the asserted input is copied exactly from the issue.'));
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

const CRASH_CODE = 'weak_test:crashed_latest:error,no_expected_from_issue';

test('reproducer: attempt 2 passes the judge\'s crashErrors on, shown in the retry prompt', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'crash' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const crashErrors = ['x.toObject is not a function', 'second error'];
  const judge = { attempt: 1, retry: true, final: false, reason: CRASH_CODE, crashErrors };
  const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.equal(rep.attempt, 2);
  assert.deepEqual(env.calls.buildReproducerPrompt[1].crashErrors, crashErrors);
  assert.ok(env.calls.runTirion[1].prompt.includes(
    'Crash error: x.toObject is not a function\nCrash error: second error\n</retry_reason>',
  ), env.calls.runTirion[1].prompt);
});

test('reproducer: attempt 1 passes crashErrors []', async (t) => {
  const env = await setup(t);
  await through(env, 'reproducer');
  assert.deepEqual(env.calls.buildReproducerPrompt[0].crashErrors, []);
  assert.ok(!env.calls.runTirion[0].prompt.includes('Crash error:'));
});

for (const [name, crashErrors] of [['missing (an older judge output)', undefined], ['null', null], ['a string', 'boom'], ['an object', { 0: 'boom' }]]) {
  test(`reproducer: attempt 2 with judge.crashErrors ${name} passes crashErrors []`, async (t) => {
    const env = await setup(t, { reproducer: [{ kind: 'crash' }, { kind: 'good' }] });
    const scout = await scoutStep({ issue: 929 }, env.deps);
    await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
    const judge = { attempt: 1, retry: true, final: false, reason: CRASH_CODE };
    if (crashErrors !== undefined) judge.crashErrors = crashErrors;
    const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
    assert.equal(rep.attempt, 2);
    assert.deepEqual(env.calls.buildReproducerPrompt[1].crashErrors, []);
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
    tzOffsetMinutes: 0, tests: run.tests, failures: run.failures, zone: 'UTC',
  });
  assert.deepEqual(check.latestRuns, [check.latest]);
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
  assert.deepEqual(check.latestRuns, []);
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

test('check_test: one value from the issue and one not is ok; notFound lists it and the summary counts it', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'mixed' }] });
  const { check } = await through(env, 'check_test');
  assert.equal(check.ok, true);
  assert.deepEqual(check.reasons, []);
  assert.deepEqual(check.notFound, [WEAK_EXPECTED]);
  assert.deepEqual(check.checked.map((c) => c.found), [true, false]);
  assert.equal(check.summary, 'ok latest failed_assertion, 1 not in the issue');
  assert.ok(!check.summary.includes(WEAK_EXPECTED), 'only the count: the summary goes into the PR');
  plain(check);
});

test('check_test: notFound is [] when every value is in the issue, and lists the values of a weak test', async (t) => {
  assert.deepEqual((await through(await setup(t), 'check_test')).check.notFound, []);
  const weak = (await through(await setup(t, { reproducer: [{ kind: 'weak' }] }), 'check_test')).check;
  assert.deepEqual(weak.notFound, [WEAK_EXPECTED]);
  assert.equal(weak.summary, 'weak expected_not_in_issue,no_expected_from_issue');
});

test('check_test: a format string without customParseFormat is weak (the tool gets the proof text)', async (t) => {
  const env = await setup(t, { checkFormatPlugin: () => ({ ok: false, reasons: ['missing_plugin:customParseFormat'] }) });
  const { check } = await through(env, 'check_test');
  assert.deepEqual(env.calls.checkFormatPlugin, [proofSource('good')]);
  assert.equal(check.ok, false);
  assert.deepEqual(check.reasons, ['missing_plugin:customParseFormat']);
  assert.equal(check.summary, 'weak missing_plugin:customParseFormat');
  assert.equal(check.latest.outcome, 'failed_assertion', 'the proof still ran');
  assert.deepEqual(check.notFound, []);
  plain(check);
});

test('check_test: reasons in order: the crash, the missing plugin, then checkTest\'s', async (t) => {
  const missing = () => ({ ok: false, reasons: ['missing_plugin:customParseFormat'] });
  const weak = await setup(t, { reproducer: [{ kind: 'weak' }], checkFormatPlugin: missing });
  assert.deepEqual((await through(weak, 'check_test')).check.reasons,
    ['missing_plugin:customParseFormat', 'expected_not_in_issue', 'no_expected_from_issue']);
  const crash = await setup(t, { reproducer: [{ kind: 'crash' }], checkFormatPlugin: missing });
  assert.deepEqual((await through(crash, 'check_test')).check.reasons.slice(0, 2),
    ['crashed_latest:load_error', 'missing_plugin:customParseFormat']);
});

test('check_test: an unsafe proof has notFound []', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'unsafe' }] });
  assert.deepEqual((await through(env, 'check_test')).check.notFound, []);
});

/** The scout of a run with several zones, and a deps whose runRepro answers per zone (the real fake otherwise). */
async function zonedCheckEnv(t, zones, answer = () => null, scenario = {}) {
  const env = await setup(t, scenario);
  const scout = { ...(await scoutStep({ issue: 929 }, env.deps)), zones };
  const base = env.tools.runRepro;
  env.tools.runRepro = async (input) => {
    const run = await base(input);
    return answer(input, run) ?? run;
  };
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools, now: () => NOW });
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, deps, {});
  return { env, deps, scout, rep };
}

test('check_test: today\'s version runs once per zone, in order; the first zone gives latest and the assertions', async (t) => {
  const zones = ['UTC', 'Asia/Tokyo', 'Europe/London'];
  const other = { method: 'equal', expected: 'another value' };
  const { env, deps, scout, rep } = await zonedCheckEnv(t, zones, (input, run) => (input.tz === 'UTC' ? null : { ...run, assertions: [other] }));
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  assert.deepEqual(env.calls.runRepro.map((c) => [c.expectedVersion, c.tz]), zones.map((z) => [LATEST, z]));
  assert.equal(env.count('installVersion'), 1, 'today\'s version is installed once');
  assert.equal(check.ok, true);
  assert.deepEqual(check.reasons, []);
  assert.equal(check.latest.zone, 'UTC');
  assert.deepEqual(check.latestRuns.map((r) => r.zone), zones);
  assert.deepEqual(check.latestRuns[0], check.latest);
  assert.ok(check.latestRuns.every((r) => r.kind === 'repro' && r.attempt === 1 && r.version === LATEST && r.outcome === 'failed_assertion'));
  assert.deepEqual(check.latestRuns.map((r) => r.tz), zones, 'tz is the zone the run resolved to');
  assert.deepEqual(env.calls.checkTest[0].assertions, makeRun(LATEST, 'failed_assertion').assertions, 'the first zone\'s assertions');
  assert.equal(check.summary, 'ok latest failed_assertion (Asia/Tokyo failed_assertion, Europe/London failed_assertion)');
  plain(check);
});

test('check_test: with several zones the summary names the zones, then the count not in the issue', async (t) => {
  const { deps, scout, rep } = await zonedCheckEnv(t, ['Asia/Tokyo', 'UTC'], () => null, { reproducer: [{ kind: 'mixed' }] });
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  assert.equal(check.summary, 'ok latest failed_assertion (Asia/Tokyo failed_assertion), 1 not in the issue');
});

test('check_test: checkTest gets the proof\'s text as source', async (t) => {
  for (const kind of ['good', 'mixed']) {
    const env = await setup(t, { reproducer: [{ kind }] });
    await through(env, 'check_test');
    assert.equal(env.count('checkTest'), 1);
    assert.equal(env.calls.checkTest[0].source, proofSource(kind));
  }
});

test('check_test: an asserted true counts when its input is in the issue, and is weak when its call is unknown', async (t) => {
  const source = proofSource('good').split('\n');
  const line = source.findIndex((text) => text.includes('assert.equal(')) + 1;
  const column = source[line - 1].indexOf('assert.equal(') + 'assert.'.length + 1;
  const withAssertion = async (place) => {
    const assertions = [{ method: 'equal', expected: true, ...place }];
    const { deps, scout, rep } = await zonedCheckEnv(t, ['UTC'], (input, run) => ({ ...run, assertions }));
    return checkTestStep({ issue: 929, scout, rep }, deps);
  };
  const found = await withAssertion({ line, column });
  assert.equal(found.ok, true);
  assert.deepEqual(found.checked, [{ method: 'equal', value: true, found: true }]);
  assert.deepEqual(found.notFound, []);
  const weak = await withAssertion({ line: null, column: null });
  assert.equal(weak.ok, false);
  assert.deepEqual(weak.reasons, ['expected_not_in_issue', 'no_expected_from_issue']);
  assert.deepEqual(weak.notFound, [true]);
  plain(weak);
});

test('check_test: a crash in a later zone is kept but does not make the test weak', async (t) => {
  const { deps, scout, rep } = await zonedCheckEnv(t, ['UTC', 'Asia/Tokyo'], (input) => (
    input.tz === 'Asia/Tokyo' ? makeRun(input.expectedVersion, 'crashed', GOOD_EXPECTED, input.tz) : null
  ));
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  assert.equal(check.ok, true);
  assert.deepEqual(check.reasons, []);
  assert.equal(check.latest.outcome, 'failed_assertion');
  assert.equal(check.latestRuns[1].outcome, 'crashed');
  assert.equal(check.latestRuns[1].zone, 'Asia/Tokyo');
  assert.equal(check.summary, 'ok latest failed_assertion (Asia/Tokyo crashed)');
});

test('check_test: a crash in the first zone is weak even when later zones pass', async (t) => {
  const { deps, scout, rep } = await zonedCheckEnv(t, ['UTC', 'Asia/Tokyo'], (input) => (
    input.tz === 'UTC' ? makeRun(input.expectedVersion, 'crashed', GOOD_EXPECTED, input.tz) : null
  ));
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  assert.equal(check.ok, false);
  assert.equal(check.reasons[0], 'crashed_latest:load_error');
  assert.equal(check.latest.outcome, 'crashed');
  assert.equal(check.latest.zone, 'UTC');
});

test('check_test: a scout without zones runs the proof in [scout.tz]', async (t) => {
  const env = await setup(t, {}, { tz: 'Asia/Tokyo' });
  const { scout, rep } = await through(env, 'reproducer');
  const { zones, ...withoutZones } = scout;
  assert.ok(zones);
  const check = await checkTestStep({ issue: 929, scout: withoutZones, rep }, env.deps);
  assert.deepEqual(env.calls.runRepro.map((c) => c.tz), ['Asia/Tokyo']);
  assert.equal(check.latest.zone, 'Asia/Tokyo');
  assert.deepEqual(check.latestRuns, [check.latest]);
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

test('probeFilePath: UTC and no zone share one name; another zone adds its name with every other character as _', () => {
  const hash = 'ab'.repeat(32);
  const plainName = path.join('C:\\c', 'probes', 'issue-1272-abababababab.json');
  assert.equal(probeFilePath('C:\\c', 1272, hash), plainName);
  assert.equal(probeFilePath('C:\\c', 1272, hash, undefined), plainName);
  assert.equal(probeFilePath('C:\\c', 1272, hash, 'UTC'), plainName);
  assert.equal(probeFilePath('C:\\c', 1272, hash, 'America/New_York'), path.join('C:\\c', 'probes', 'issue-1272-abababababab-America_New_York.json'));
  assert.equal(probeFilePath('C:\\c', 1272, hash, 'Etc/GMT+5'), path.join('C:\\c', 'probes', 'issue-1272-abababababab-Etc_GMT_5.json'));
  assert.equal(probeFilePath('C:\\c', 1272, hash, 'Etc/GMT-5'), path.join('C:\\c', 'probes', 'issue-1272-abababababab-Etc_GMT-5.json'));
  assert.notEqual(probeFilePath('C:\\c', 1272, hash, 'Asia/Tokyo'), probeFilePath('C:\\c', 1272, hash, 'Asia/Kolkata'));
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
  assert.equal(exam.tz, 'UTC');
  assert.deepEqual(exam.zoneRuns, []);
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

// ---------- examiner: the zone ----------

const ZONES = ['UTC', 'America/New_York'];

/**
 * A scout with two zones and the proof and check_test run through them. `outcomes(version, tz)` gives the run outcome
 * (or null for the fake's default).
 */
async function zonedExamEnv(t, outcomes, scenario = {}, zones = ZONES) {
  const env = await setup(t, scenario);
  const scout = { ...(await scoutStep({ issue: 929 }, env.deps)), zones };
  const base = env.tools.runRepro;
  env.tools.runRepro = async (input) => {
    const run = await base(input);
    const outcome = outcomes(input.expectedVersion, input.tz);
    return outcome ? makeRun(input.expectedVersion, outcome, GOOD_EXPECTED, input.tz) : run;
  };
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools, now: () => NOW });
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, deps, {});
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  return { env, deps, scout, rep, check };
}

const reportedCalls = (env) => env.calls.runRepro.filter((c) => c.expectedVersion === REPORTED).map((c) => c.tz);

test('examiner: a zone after UTC failing on the reported version is the chosen zone', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, (v, tz) => (tz === 'UTC' ? 'passed' : 'failed_assertion'));
  assert.equal(check.ok, true);
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.tz, 'America/New_York');
  assert.equal(exam.reported.outcome, 'failed_assertion');
  assert.equal(exam.reported.version, REPORTED);
  assert.equal(exam.reported.zone, 'America/New_York');
  assert.deepEqual(exam.latest, check.latestRuns[1], 'latest is check_test\'s run of the chosen zone');
  assert.equal(exam.latest.zone, 'America/New_York');
  assert.equal(exam.zoneRuns.length, 1);
  assert.equal(exam.zoneRuns[0].zone, 'UTC');
  assert.equal(exam.zoneRuns[0].version, REPORTED);
  assert.equal(exam.zoneRuns[0].outcome, 'passed');
  assert.deepEqual(reportedCalls(env), ['UTC', 'America/New_York']);
  assert.equal(exam.fixVersion, null);
  assert.equal(env.count('findFixVersion'), 0);
  assert.equal(exam.summary, 'reported failed_assertion, latest failed_assertion, zone America/New_York');
  plain(exam);
});

test('examiner: the first zone failing stops the zone loop and is the chosen zone (no zone suffix)', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, (v) => (compareVersions(v, '1.10.5') >= 0 ? 'passed' : 'failed_assertion'));
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.deepEqual(reportedCalls(env), ['UTC'], 'the second zone is not run once the first one fails');
  assert.equal(exam.tz, 'UTC');
  assert.deepEqual(exam.zoneRuns, []);
  assert.equal(exam.fixVersion, '1.10.5');
  assert.equal(exam.summary, 'reported failed_assertion, latest passed, fix 1.10.5');
});

test('examiner: no zone failing → the first zone, whose reported run is kept', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, () => 'passed');
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.tz, 'UTC');
  assert.equal(exam.reported.outcome, 'passed');
  assert.equal(exam.reported.zone, 'UTC');
  // Contract ambiguity (reported): zoneRuns is "the zones tried before it (not chosen)"; read as the other zones tried.
  assert.deepEqual(exam.zoneRuns.map((r) => [r.zone, r.version, r.outcome]), [['America/New_York', REPORTED, 'passed']]);
  assert.deepEqual(reportedCalls(env), ['UTC', 'America/New_York'], 'every zone was tried');
  assert.deepEqual(exam.latest, check.latestRuns[0]);
  assert.equal(exam.fixVersion, null);
  assert.equal(env.count('findFixVersion'), 0);
  assert.equal(exam.summary, 'reported passed, latest passed');
});

test('examiner: the fix search probes in the chosen zone and saves its probes under that zone\'s file', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, (v, tz) => {
    if (tz === 'UTC') return 'passed';
    return compareVersions(v, '1.10.5') >= 0 ? 'passed' : 'failed_assertion';
  });
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.tz, 'America/New_York');
  assert.equal(exam.fixVersion, '1.10.5');
  assert.equal(exam.fixSearch.outcome, 'found');
  const probed = env.calls.runRepro.filter((c) => c.expectedVersion !== REPORTED && c.expectedVersion !== LATEST);
  assert.ok(probed.length > 0);
  assert.ok(probed.every((c) => c.tz === 'America/New_York'), probed.map((c) => c.tz).join(','));
  const file = probeFilePath(env.config.cacheDir, 929, rep.proofSha256, 'America/New_York');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.issue, 929);
  assert.equal(saved.proofSha256, rep.proofSha256);
  assert.deepEqual(saved.saved, Object.fromEntries(exam.fixSearch.probes.map((p) => [p.version, p.outcome])));
  assert.equal(existsSync(probeFilePath(env.config.cacheDir, 929, rep.proofSha256)), false, 'nothing under the UTC file name');
  assert.equal(exam.summary, 'reported failed_assertion, latest passed, fix 1.10.5, zone America/New_York');
});

test('examiner: probes saved for one zone are not read for another', async (t) => {
  const { env, deps, scout, rep } = await zonedExamEnv(t, (v) => (compareVersions(v, '1.10.5') >= 0 ? 'passed' : 'failed_assertion'));
  const utcFile = probeFilePath(env.config.cacheDir, 929, rep.proofSha256, 'UTC');
  await mkdir(path.dirname(utcFile), { recursive: true });
  await writeFile(utcFile, JSON.stringify({ issue: 929, proofSha256: rep.proofSha256, saved: { '1.10.4': 'passed', '1.10.0': 'passed' } }));
  const nyScout = { ...scout, zones: ['America/New_York'] };
  const nyCheck = await checkTestStep({ issue: 929, scout: nyScout, rep }, deps);
  const exam = await examinerStep({ issue: 929, scout: nyScout, rep, check: nyCheck }, deps);
  assert.equal(exam.tz, 'America/New_York');
  assert.equal(exam.fixVersion, '1.10.5');
  assert.ok(exam.fixSearch.probes.every((p) => p.saved === false), 'the UTC file was not used');
  assert.ok(existsSync(probeFilePath(env.config.cacheDir, 929, rep.proofSha256, 'America/New_York')), 'its own file was written');
});

// ---------- zones run in order: the issue's zones first, the base zone last ----------

const NY_FIRST = ['America/New_York', 'UTC'];

test('check_test: zones [NY, UTC] run in that order and the base (UTC) run is `latest` and gives the assertions', async (t) => {
  const other = { method: 'equal', expected: 'another value' };
  const { env, deps, scout, rep } = await zonedCheckEnv(t, NY_FIRST, (input, run) => (input.tz === 'UTC' ? null : { ...run, assertions: [other] }));
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  assert.deepEqual(env.calls.runRepro.map((c) => [c.expectedVersion, c.tz]), NY_FIRST.map((z) => [LATEST, z]));
  assert.equal(check.ok, true);
  assert.equal(check.latest.zone, 'UTC');
  assert.deepEqual(check.latestRuns.map((r) => r.zone), NY_FIRST);
  assert.deepEqual(check.latestRuns[1], check.latest);
  assert.deepEqual(env.calls.checkTest[0].assertions, makeRun(LATEST, 'failed_assertion').assertions, 'the base zone\'s assertions');
  assert.equal(check.summary, 'ok latest failed_assertion (America/New_York failed_assertion)');
  plain(check);
});

test('check_test: zones [NY, UTC]: a crash in UTC is weak, a crash in NY is not', async (t) => {
  const utcCrash = await zonedCheckEnv(t, NY_FIRST, (input) => (
    input.tz === 'UTC' ? makeRun(input.expectedVersion, 'crashed', GOOD_EXPECTED, input.tz) : null
  ));
  const weak = await checkTestStep({ issue: 929, scout: utcCrash.scout, rep: utcCrash.rep }, utcCrash.deps);
  assert.equal(weak.ok, false);
  assert.equal(weak.reasons[0], 'crashed_latest:load_error');
  assert.equal(weak.latest.zone, 'UTC');
  const nyCrash = await zonedCheckEnv(t, NY_FIRST, (input) => (
    input.tz === 'America/New_York' ? makeRun(input.expectedVersion, 'crashed', GOOD_EXPECTED, input.tz) : null
  ));
  const fine = await checkTestStep({ issue: 929, scout: nyCrash.scout, rep: nyCrash.rep }, nyCrash.deps);
  assert.equal(fine.ok, true);
  assert.equal(fine.latest.outcome, 'failed_assertion');
  assert.equal(fine.latestRuns[0].outcome, 'crashed');
});

test('examiner: zones [NY, UTC], no zone failing on the reported version → the base zone, no zone tag', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, () => 'passed', {}, NY_FIRST);
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.tz, 'UTC');
  assert.equal(exam.reported.zone, 'UTC');
  assert.equal(exam.reported.outcome, 'passed');
  assert.deepEqual(reportedCalls(env), ['America/New_York', 'UTC'], 'the zones are tried in order');
  assert.equal(exam.summary, 'reported passed, latest passed');
});

test('examiner: zones [NY, UTC], an issue zone failing → that zone is chosen, the summary carries the tag', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, (v, tz) => {
    if (tz === 'UTC') return 'failed_assertion';
    return compareVersions(v, '1.10.5') >= 0 ? 'passed' : 'failed_assertion';
  }, {}, NY_FIRST);
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.tz, 'America/New_York');
  assert.equal(exam.reported.zone, 'America/New_York');
  assert.equal(exam.reported.outcome, 'failed_assertion');
  assert.deepEqual(reportedCalls(env), ['America/New_York'], 'the first failing zone ends the loop');
  assert.equal(exam.latest.zone, 'America/New_York');
  assert.equal(exam.latest.outcome, 'passed');
  assert.equal(exam.fixVersion, '1.10.5');
  const probed = env.calls.runRepro.filter((c) => c.expectedVersion !== REPORTED && c.expectedVersion !== LATEST);
  assert.ok(probed.length > 0);
  assert.ok(probed.every((c) => c.tz === 'America/New_York'), probed.map((c) => c.tz).join(','));
  assert.equal(exam.summary, 'reported failed_assertion, latest passed, fix 1.10.5, zone America/New_York');
});

test('examiner: zones [NY, UTC], both failing → the first in order (NY) is chosen', async (t) => {
  const { deps, scout, rep, check } = await zonedExamEnv(t, () => 'failed_assertion', {}, NY_FIRST);
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.tz, 'America/New_York');
  assert.equal(exam.summary, 'reported failed_assertion, latest failed_assertion, zone America/New_York');
});

test('examiner: reported equals latest with several zones → the reported runs are check_test\'s latestRuns', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, (v, tz) => (tz === 'UTC' ? 'passed' : 'failed_assertion'));
  const installs = env.count('installVersion');
  const runs = env.count('runRepro');
  const exam = await examinerStep({ issue: 929, scout: { ...scout, reportedVersion: LATEST }, rep, check }, deps);
  assert.equal(env.count('installVersion'), installs);
  assert.equal(env.count('runRepro'), runs, 'nothing is run again');
  assert.equal(exam.tz, 'America/New_York');
  assert.deepEqual(exam.reported, check.latestRuns[1]);
  assert.deepEqual(exam.latest, check.latestRuns[1]);
  assert.deepEqual(exam.zoneRuns, [check.latestRuns[0]]);
});

test('examiner: reported equals latest and check_test has no latestRuns → its latest run is used', async (t) => {
  const env = await setup(t);
  const { scout, rep, check } = await through(env, 'check_test');
  const { latestRuns, ...withoutRuns } = check;
  assert.ok(latestRuns);
  const runs = env.count('runRepro');
  const exam = await examinerStep({ issue: 929, scout: { ...scout, reportedVersion: LATEST }, rep, check: withoutRuns }, env.deps);
  assert.deepEqual(exam.reported, check.latest);
  assert.deepEqual(exam.latest, check.latest);
  assert.equal(env.count('runRepro'), runs);
});

test('examiner: the reported version not installing with several zones → no reported run, the first zone, a note', async (t) => {
  const { env, deps, scout, rep, check } = await zonedExamEnv(t, () => null, { installs: { [REPORTED]: 'not_found' } });
  const exam = await examinerStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(exam.reported, null);
  assert.equal(exam.tz, 'UTC');
  assert.ok(exam.notes.includes(`install_failed:${REPORTED}:not_found`), exam.notes.join(';'));
  assert.deepEqual(reportedCalls(env), []);
  assert.equal(exam.summary, 'reported not_run, latest failed_assertion');
});

test('examiner: records that share a commit never make a duplicate; an unreadable ledger is not even noticed', async (t) => {
  const env = await setup(t, { fixedIn: '1.10.5' });
  await writeRecord({ dir: env.config.ledgerDir, record: { issue: 100, commit: 'abc' } });
  await writeRecord({ dir: env.config.ledgerDir, record: { issue: 929, commit: 'abc' } });
  await writeFile(path.join(env.config.ledgerDir, '101.json'), 'not json');
  const { exam } = await through(env);
  assert.equal(exam.duplicateOf, null);
  assert.equal(exam.commit, null);
  assert.equal(exam.failingLine, null);
  assert.equal(exam.summary, 'reported failed_assertion, latest passed, fix 1.10.5');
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
    attempt: 1, skipped: false, outcome: 'ok', mistakenReport: false, veto: false, reason: 'Faithful to the report.', costUsd: 0.05,
    modelRequests: 1, summary: 'no veto: Faithful to the report. [requests 1]',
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
  assert.equal(call.prompt, buildScepticPrompt({ issue: scout.issue, testSource: proofSource('good'), tz: scout.tz, zones: scout.zones }));
});

test('sceptic: the prompt gets the scout\'s zones, or [tz] when the scout has none', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  const zoned = { ...scout, zones: ['UTC', 'America/New_York'] };
  await scepticStep({ issue: 929, scout: zoned, rep, exam }, env.deps, {});
  assert.deepEqual(env.calls.buildScepticPrompt[0].zones, ['UTC', 'America/New_York']);
  const { zones, ...withoutZones } = scout;
  assert.ok(zones);
  await scepticStep({ issue: 929, scout: withoutZones, rep, exam }, env.deps, {});
  assert.deepEqual(env.calls.buildScepticPrompt[1].zones, ['UTC']);
});

test('sceptic: verdictZone is exam.tz, the zone the Examiner\'s verdict came from', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  const zoned = { ...scout, zones: ['America/New_York', 'UTC'] };
  await scepticStep({ issue: 929, scout: zoned, rep, exam: { ...exam, tz: 'America/New_York' } }, env.deps, {});
  assert.equal(env.calls.buildScepticPrompt[0].verdictZone, 'America/New_York');
  const prompt = env.calls['runTirion:sceptic'][0].prompt;
  assert.equal(prompt, buildScepticPrompt({
    issue: scout.issue, testSource: proofSource('good'), tz: scout.tz, zones: ['America/New_York', 'UTC'], verdictZone: 'America/New_York',
  }));
  assert.ok(prompt.replace(/\s+/g, ' ').includes('The verdict uses the run in America/New_York.'));
});

test('sceptic: verdictZone falls back to scout.tz when exam.tz is missing', async (t) => {
  const env = await setup(t, {}, { tz: 'Asia/Kolkata' });
  const { scout, rep, exam } = await through(env);
  const { tz, ...withoutTz } = exam;
  assert.ok(tz);
  await scepticStep({ issue: 929, scout, rep, exam: withoutTz }, env.deps, {});
  assert.equal(env.calls.buildScepticPrompt[0].verdictZone, 'Asia/Kolkata');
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
  assert.equal(out.summary, 'veto: Expected value is made up. [requests 1]');
});

test('sceptic: mistakenReport is the valid answer\'s flag, and changes neither the veto nor the summary', async (t) => {
  for (const veto of [false, true]) {
    const outs = [];
    for (const mistakenReport of [true, false]) {
      const env = await setup(t, { sceptic: [{ mistakenReport, veto, reason: 'true is the correct result.' }] });
      const { scout, rep, exam } = await through(env);
      const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
      assert.equal(out.mistakenReport, mistakenReport);
      assert.equal(out.veto, veto);
      assert.equal(out.summary, `${veto ? 'veto' : 'no veto'}: true is the correct result. [requests 1]`);
      plain(out);
      outs.push(out);
    }
    assert.deepEqual({ ...outs[0], mistakenReport: false }, outs[1]);
  }
});

test('sceptic: a failed review has mistakenReport false, whatever its unusable answer said', async (t) => {
  const said = { mistakenReport: true, veto: false, reason: 'x' };
  for (const answer of [
    { outcome: 'timeout', output: said, reason: 'exit_143' },
    { outcome: 'failed', output: said, reason: 'boom' },
    { outcome: 'ok', output: { ...said, veto: 'no' } },
    { outcome: 'ok', output: { ...said, mistakenReport: 'true' } },
  ]) {
    const env = await setup(t, { sceptic: [answer, answer] });
    const { scout, rep, exam } = await through(env);
    const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
    assert.notEqual(out.outcome, 'ok');
    assert.equal(out.mistakenReport, false, JSON.stringify(answer));
    assert.equal(out.veto, false);
  }
});

test('sceptic: an answer without mistakenReport is not valid: asked once more, then the second answer\'s flag counts', async (t) => {
  const env = await setup(t, {
    sceptic: [{ outcome: 'ok', output: { veto: false, reason: 'Faithful.' } }, { mistakenReport: true, veto: false, reason: 'Misread.' }],
  });
  const { scout, rep, exam } = await through(env);
  const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  assert.equal(env.count('runTirion:sceptic'), 2);
  assert.equal(out.outcome, 'ok');
  assert.equal(out.mistakenReport, true);
  assert.equal(out.reason, 'Misread.');
});

for (const [name, answer, outcome, reason] of [
  ['timeout', { outcome: 'timeout', reason: 'exit_143' }, 'timeout', 'sceptic_timeout:exit_143'],
  ['failed', { outcome: 'failed', reason: 'boom' }, 'failed', 'sceptic_failed:boom'],
  ['schema_invalid', { outcome: 'ok', output: { veto: 'no', reason: 'x' } }, 'schema_invalid', 'sceptic_schema_invalid:veto_not_boolean'],
]) {
  test(`sceptic: ${name} twice is no answer: never a veto, the outcome says so`, async (t) => {
    const env = await setup(t, { sceptic: [answer, answer] });
    const { scout, rep, exam } = await through(env);
    const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
    assert.equal(out.skipped, false);
    assert.equal(out.outcome, outcome);
    assert.equal(out.veto, false);
    assert.equal(out.reason, reason);
    assert.equal(out.modelRequests, 2);
    assert.ok(Math.abs(out.costUsd - 0.1) < 1e-9, String(out.costUsd));
    assert.equal(out.summary, `no answer: ${reason} [requests 2]`);
    assert.equal(env.count('runTirion:sceptic'), SCEPTIC_TRIES, 'no third call');
    plain(out);
  });

  test(`sceptic: ${name} once, then an answer: the second answer counts, cost and requests summed`, async (t) => {
    const env = await setup(t, { sceptic: [{ ...answer, cost: 0.1, requests: 3 }, { veto: true, reason: 'Made up.', cost: 0.02, requests: 2 }] });
    const { scout, rep, exam } = await through(env);
    const signal = new AbortController().signal;
    const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, { signal });
    assert.equal(out.outcome, 'ok');
    assert.equal(out.veto, true);
    assert.equal(out.reason, 'Made up.');
    assert.ok(Math.abs(out.costUsd - 0.12) < 1e-9, String(out.costUsd));
    assert.equal(out.modelRequests, 5);
    assert.equal(out.summary, 'veto: Made up. [requests 5]');
    const [first, second, ...rest] = env.calls['runTirion:sceptic'];
    assert.equal(rest.length, 0);
    assert.deepEqual(second, first, 'the same call, in the same session');
    assert.equal(second.signal, signal);
  });
}

test('sceptic: two different failures: the outcome and reason are the last call\'s', async (t) => {
  const env = await setup(t, { sceptic: [{ outcome: 'failed', reason: 'boom' }, { outcome: 'timeout', reason: 'exit_143' }] });
  const { scout, rep, exam } = await through(env);
  const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  assert.equal(out.outcome, 'timeout');
  assert.equal(out.reason, 'sceptic_timeout:exit_143');
});

test('sceptic: a valid first answer makes no second call', async (t) => {
  for (const veto of [true, false]) {
    const env = await setup(t, { sceptic: [{ veto, reason: 'Said once.' }] });
    const { scout, rep, exam } = await through(env);
    await scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
    assert.equal(env.count('runTirion:sceptic'), 1, String(veto));
  }
});

test('sceptic: a signal aborted during the first call makes no second call', async (t) => {
  const controller = new AbortController();
  const env = await setup(t, { sceptic: [{ outcome: 'timeout', reason: 'exit_143', before: () => controller.abort() }] });
  const { scout, rep, exam } = await through(env);
  const out = await scepticStep({ issue: 929, scout, rep, exam }, env.deps, { signal: controller.signal });
  assert.equal(env.count('runTirion:sceptic'), 1);
  assert.equal(out.outcome, 'timeout');
  assert.equal(out.veto, false);
  assert.equal(out.reason, 'sceptic_timeout:exit_143');
  assert.ok(Math.abs(out.costUsd - 0.05) < 1e-9);
  assert.equal(out.modelRequests, 1);
});

test('sceptic: modelRequests sums the calls that reported any, null when none did', async (t) => {
  const run = async (sceptic) => {
    const env = await setup(t, { sceptic });
    const { scout, rep, exam } = await through(env);
    return scepticStep({ issue: 929, scout, rep, exam }, env.deps, {});
  };
  const failed = { outcome: 'timeout', reason: 'exit_143', requests: null };
  assert.equal((await run([failed, failed])).modelRequests, null);
  assert.equal((await run([failed, { veto: false, reason: 'Fine.', requests: 4 }])).modelRequests, 4);
});

test('sceptic: notInIssue is check_test\'s notFound, listed in the prompt', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'mixed' }] });
  const { scout, rep, check, exam } = await through(env);
  await scepticStep({ issue: 929, scout, rep, exam, check }, env.deps, {});
  assert.deepEqual(env.calls.buildScepticPrompt[0].notInIssue, [WEAK_EXPECTED]);
  const { prompt } = env.calls['runTirion:sceptic'][0];
  assert.ok(prompt.includes(`<values_not_in_issue>\n"${WEAK_EXPECTED}"\n</values_not_in_issue>`));
});

test('sceptic: a boolean in check_test\'s notFound is listed in the prompt', async (t) => {
  const env = await setup(t);
  const { scout, rep, check, exam } = await through(env);
  await scepticStep({ issue: 929, scout, rep, exam, check: { ...check, notFound: [false, 31] } }, env.deps, {});
  assert.deepEqual(env.calls.buildScepticPrompt[0].notInIssue, [false, 31]);
  assert.ok(env.calls['runTirion:sceptic'][0].prompt.includes('<values_not_in_issue>\nfalse, 31\n</values_not_in_issue>'));
});

test('sceptic: notInIssue is [] without a check, without its notFound, or with another attempt\'s check', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam, check } = await through(env);
  const { notFound, ...withoutNotFound } = check;
  assert.deepEqual(notFound, []);
  for (const given of [undefined, null, withoutNotFound, check, { ...check, attempt: 2, notFound: ['stale'] }]) {
    await scepticStep({ issue: 929, scout, rep, exam, check: given }, env.deps, {});
    assert.deepEqual(env.calls.buildScepticPrompt.at(-1).notInIssue, []);
    assert.ok(!env.calls['runTirion:sceptic'].at(-1).prompt.includes('values_not_in_issue'));
  }
});

test('sceptic: skipped when its answer cannot change the outcome (unsettled)', async (t) => {
  const env = await setup(t);
  const { scout, rep, exam } = await through(env);
  const unsettled = { ...exam, latest: { ...exam.latest, outcome: 'passed' }, fixVersion: null };
  const out = await scepticStep({ issue: 929, scout, rep, exam: unsettled }, env.deps, {});
  assert.deepEqual(out, {
    attempt: 1, skipped: true, outcome: 'skipped', mistakenReport: false, veto: false, reason: 'not_needed:no_fix_version', costUsd: 0,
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
  assert.ok(out.summary.endsWith(' [requests 1]'), out.summary);
  const clipped = out.summary.slice('no veto: '.length, -' [requests 1]'.length).replace(/…$/, '');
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
  fixVersion: null, fixSearch: null, duplicateOf: null, commit: null, failingLine: null, level: 'version', tz: 'UTC', zoneRuns: [],
  notes: [], summary: 's', ...extra,
});
// open_pr and sonar_gate outputs: skipped (gate off) by default, 'opened' / 'passed' / 'failed' for a gate run.
const SHA = 'a'.repeat(40);
const prOf = (attempt, extra = {}) => ({
  attempt, ready: true, outcome: 'skipped', number: null, url: null, headSha: null, branch: null, path: null, reason: 'gate_off',
  summary: 'skipped gate_off', ...extra,
});
const openedPrOf = (attempt, extra = {}) => prOf(attempt, {
  outcome: 'opened', number: 14, url: 'https://github.com/fork/dayjs/pull/14', headSha: SHA, branch: 'nightshift/issue-929-test',
  path: 'test/nightshift/issue-929.test.js', reason: null, summary: `opened #14 ${SHA.slice(0, 12)}`, ...extra,
});
const gateOf = (attempt, extra = {}) => ({
  attempt, ok: true, outcome: 'skipped', reason: 'gate_off', gateStatus: null, analysedSha: null, issueCount: 0, rules: [],
  findings: [], summary: 'skipped gate_off', ...extra,
});
const passedGateOf = (attempt, extra = {}) => gateOf(attempt, { outcome: 'passed', reason: 'ok', gateStatus: 'OK', analysedSha: SHA, summary: 'passed', ...extra });
const FINDINGS = [{ rule: 'javascript:S2699', line: 3, message: 'Add at least one assertion to this test case.' }];
const failedGateOf = (attempt, extra = {}) => gateOf(attempt, {
  ok: false, outcome: 'failed', reason: 'new_issues', gateStatus: 'OK', analysedSha: SHA, issueCount: 1, rules: ['javascript:S2699'],
  findings: FINDINGS, summary: 'failed new_issues', ...extra,
});

/**
 * judgeStep with this attempt's skipped open_pr and sonar_gate outputs (the ones a gate-off run has), unless the test gives
 * its own (null included). A run that wrote no proof or a weak test never reaches open_pr, so it gets none.
 */
async function judgeWith(args, deps) {
  const attempt = args.rep?.attempt;
  const reachesPr = args.rep?.outcome === 'written' && args.check?.ok === true && args.check.attempt === attempt;
  const defaults = reachesPr ? { pr: prOf(attempt), gate: gateOf(attempt) } : { pr: null, gate: null };
  return judgeStep({ ...defaults, ...args }, deps);
}
const scepticOf = (attempt, veto = false, reason = 'Faithful.', mistakenReport = false) => ({
  attempt, skipped: false, outcome: 'ok', mistakenReport, veto, reason, costUsd: 0.05, modelRequests: 1, summary: 's',
});

async function judgeEnv(t) {
  return (await setup(t)).deps;
}

test('judge: still_broken on attempt 1 is final; runs and cost', async (t) => {
  const deps = await judgeEnv(t);
  const rep = repOf(1);
  const exam = examOf(1);
  const out = await judgeWith({ issue: 929, rep, check: checkOf(1), exam, sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.retry, false);
  assert.equal(out.final, true);
  assert.equal(out.verdict, 'still_broken');
  assert.equal(out.reason, 'fails_today');
  assert.equal(out.fixVersion, null);
  assert.equal(out.duplicateOf, null);
  assert.equal(out.proofFile, rep.proofFile);
  assert.ok(Math.abs(out.totalCostUsd - 0.25) < 1e-9);
  // A skipped gate may or may not add a 'gate' run ("when the gate ran"): the other runs are checked without it.
  assert.deepEqual(out.runs.filter((r) => r.kind !== 'gate'), [
    {
      kind: 'attempt', attempt: 1, proof: 'written', reason: 'fails_today', retry: false,
      sceptic: { skipped: false, mistakenReport: false, veto: false, reason: 'Faithful.' },
    },
    exam.reported,
    exam.latest,
  ]);
  assert.equal(out.summary, 'still_broken fails_today');
  assert.equal(out.tz, 'UTC', 'the Examiner\'s zone');
  assert.deepEqual(out.notFound, []);
  assert.deepEqual(out.sonarFindings, []);
  assert.deepEqual(out.crashErrors, []);
  assert.equal(out.pr, null, 'gate off: no published PR');
  assert.ok(out.gate === null || out.gate.outcome === 'skipped', 'gate off: null or the skipped gate');
  plain(out);
});

test('judge: a veto on attempt 1 sends it back', async (t) => {
  const deps = await judgeEnv(t);
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.verdict, null);
  assert.equal(out.reason, 'sceptic_veto:Made up.');
  assert.equal(out.summary, 'retry sceptic_veto:Made up.');
});

for (const outcome of ['timeout', 'failed', 'schema_invalid']) {
  test(`judge: a Sceptic without an answer (${outcome}) ends the issue as sceptic_failed on any attempt`, async (t) => {
    const deps = await judgeEnv(t);
    for (const attempt of [1, 2]) {
      for (const veto of [false, true]) {
        const sceptic = { ...scepticOf(attempt, veto, `sceptic_${outcome}:x`), outcome };
        const exam = examOf(attempt, { latest: repro(attempt, LATEST, 'passed'), fixVersion: '1.10.5', tz: 'America/New_York' });
        const out = await judgeWith({ issue: 929, rep: repOf(attempt), check: checkOf(attempt, true, exam.latest), exam, sceptic, prev: null }, deps);
        const label = `attempt ${attempt} veto ${veto}`;
        assert.equal(out.attempt, attempt, label);
        assert.equal(out.retry, false, label);
        assert.equal(out.final, true, label);
        assert.equal(out.verdict, 'could_not_reproduce', label);
        assert.equal(out.reason, 'sceptic_failed', label);
        assert.equal(out.summary, 'could_not_reproduce sceptic_failed', label);
        assert.equal(out.fixVersion, '1.10.5', label);
        assert.equal(out.tz, 'America/New_York', label);
        assert.equal(out.runs[0].reason, 'sceptic_failed', label);
        assert.equal(out.runs[0].retry, false, label);
        assert.equal(out.runs[0].sceptic.reason, `sceptic_${outcome}:x`, label);
        assert.ok(out.runs.some((r) => r.kind === 'repro' && r.version === REPORTED), label);
        assert.ok(out.runs.some((r) => r.kind === 'repro' && r.version === LATEST), label);
        assert.ok(Math.abs(out.totalCostUsd - 0.25) < 1e-9, label);
        plain(out);
      }
    }
  });
}

test('judge: values not in the issue of an ok check_test are not retry feedback', async (t) => {
  const deps = await judgeEnv(t);
  const check = { ...checkOf(1), checked: [{ method: 'equal', value: 30, found: true }, { method: 'equal', value: 31, found: false }], notFound: [31] };
  const out = await judgeWith({ issue: 929, rep: repOf(1), check, exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(out.reason, 'sceptic_veto:Made up.');
  assert.equal(out.retry, true);
  assert.deepEqual(out.notFound, []);
});

test('judge: a veto on attempt 2 is final could_not_reproduce; runs and cost accumulate', async (t) => {
  const deps = await judgeEnv(t);
  const prev = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  const out = await judgeWith({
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
  const out = await judgeWith({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.verdict, null);
  assert.equal(out.reason, 'weak_test:expected_not_in_issue');
  assert.deepEqual(out.runs, [
    { kind: 'attempt', attempt: 1, proof: 'written', reason: 'weak_test:expected_not_in_issue', retry: true, sceptic: null },
    check.latest,
  ]);
  assert.ok(Math.abs(out.totalCostUsd - 0.2) < 1e-9);
  assert.equal(out.tz, null, 'a weak test used none of the Examiner\'s runs');
  assert.deepEqual(out.sonarFindings, []);
});

test('judge: no proof is unsettled; on attempt 2 the last pass\'s stale outputs are ignored', async (t) => {
  const deps = await judgeEnv(t);
  const first = await judgeWith({ issue: 929, rep: repOf(1, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(first.retry, true);
  assert.equal(first.reason, 'no_proof:exit_143');
  assert.deepEqual(first.runs, [{ kind: 'attempt', attempt: 1, proof: 'no_proof', reason: 'no_proof:exit_143', retry: true, sceptic: null }]);

  // Attempt 2 fails to write; check/exam/sceptic left in the state are attempt 1's and must not count.
  const out = await judgeWith({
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
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1, true, exam.latest), exam, sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(out.verdict, 'already_fixed');
  assert.equal(out.reason, 'fixed_by_version');
  assert.equal(out.fixVersion, '1.10.5');
  assert.deepEqual(out.runs.at(-1), { kind: 'fix_search', attempt: 1, ...fixSearch });
});

test('judge: a skipped sceptic costs nothing and an unsettled final reason comes from decideVerdict', async (t) => {
  const deps = await judgeEnv(t);
  const exam = examOf(2, { latest: repro(2, LATEST, 'passed'), reported: repro(2, REPORTED, 'passed') });
  const sceptic = { attempt: 2, skipped: true, outcome: 'skipped', veto: false, reason: 'not_needed:passes_on_both', costUsd: 0, modelRequests: null, summary: 's' };
  const out = await judgeWith({ issue: 929, rep: repOf(2), check: checkOf(2, true, exam.latest), exam, sceptic, prev: null }, deps);
  assert.equal(out.verdict, 'could_not_reproduce');
  assert.equal(out.reason, 'passes_on_both');
  assert.ok(Math.abs(out.totalCostUsd - 0.2) < 1e-9);
  assert.deepEqual(out.runs[0].sceptic, { skipped: true, mistakenReport: false, veto: false, reason: 'not_needed:passes_on_both' });
});

test('judge: wiring bugs are TypeErrors', async (t) => {
  const deps = await judgeEnv(t);
  await assert.rejects(judgeWith({ issue: 0, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1), prev: null }, deps), TypeError);
  await assert.rejects(judgeWith({ issue: 929, rep: repOf(0), check: null, exam: null, sceptic: null, prev: null }, deps), TypeError);
  await assert.rejects(judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: null, sceptic: null, prev: null }, deps), TypeError);
});

test('judge: a test that passed check_test with this attempt\'s Sceptic output missing is a TypeError, never "no veto"', async (t) => {
  const deps = await judgeEnv(t);
  const message = 'sceptic is missing for a test that passed check_test';
  await assert.rejects(
    judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: null, prev: null }, deps),
    (error) => error instanceof TypeError && error.message.includes(message),
  );
  await assert.rejects(
    judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: undefined, prev: null }, deps),
    (error) => error instanceof TypeError && error.message.includes(message),
  );
});

test('judge: a Sceptic output from another attempt counts as missing (TypeError)', async (t) => {
  const deps = await judgeEnv(t);
  const prev = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(prev.retry, true);
  // Attempt 2 passed check_test and the Examiner ran, but the Sceptic output left in the state is attempt 1's.
  await assert.rejects(
    judgeWith({ issue: 929, rep: repOf(2), check: checkOf(2), exam: examOf(2), sceptic: scepticOf(1), prev }, deps),
    (error) => error instanceof TypeError && error.message.includes('sceptic is missing for a test that passed check_test'),
  );
});

// ---------- judgeStep: the mistaken-report flag ----------

test('judge: mistakenReport is saved with the attempt and changes nothing else, with and without a veto', async (t) => {
  const deps = await judgeEnv(t);
  for (const attempt of [1, 2]) {
    for (const veto of [false, true]) {
      const judged = (flag) => judgeWith({
        issue: 929, rep: repOf(attempt), check: checkOf(attempt), exam: examOf(attempt), sceptic: scepticOf(attempt, veto, 'Why.', flag), prev: null,
      }, deps);
      const [flagged, clear] = [await judged(true), await judged(false)];
      const label = `attempt ${attempt} veto ${veto}`;
      assert.deepEqual(flagged.runs[0].sceptic, { skipped: false, mistakenReport: true, veto, reason: 'Why.' }, label);
      assert.deepEqual(clear.runs[0].sceptic, { skipped: false, mistakenReport: false, veto, reason: 'Why.' }, label);
      assert.equal(flagged.verdict, veto ? (attempt === 1 ? null : 'could_not_reproduce') : 'still_broken', label);
      assert.equal(flagged.reason, veto ? 'sceptic_veto:Why.' : 'fails_today', label);
      assert.equal(flagged.retry, veto && attempt === 1, label);
      const [first, ...rest] = flagged.runs;
      const unflagged = { ...flagged, runs: [{ ...first, sceptic: { ...first.sceptic, mistakenReport: false } }, ...rest] };
      assert.deepEqual(unflagged, clear, label);
      plain(flagged);
    }
  }
});

test('judge: mistakenReport is saved as true only when the Sceptic\'s output has exactly true', async (t) => {
  const deps = await judgeEnv(t);
  for (const value of [undefined, null, 'true', 1, {}]) {
    const sceptic = scepticOf(1);
    if (value === undefined) delete sceptic.mistakenReport;
    else sceptic.mistakenReport = value;
    const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic, prev: null }, deps);
    assert.equal(out.runs[0].sceptic.mistakenReport, false, JSON.stringify(value));
  }
});

// ---------- judgeStep: crashErrors ----------

const crashRun = (attempt, version, messages, extra = {}) => ({
  ...repro(attempt, version, 'crashed'), failures: messages.map((message) => ({ name: 't', kind: 'error', message })), ...extra,
});
const crashedCheck = (attempt, latest, extra = {}) => ({
  ...checkOf(attempt, false, latest), reasons: ['crashed_latest:error', 'no_expected_from_issue'], ...extra,
});
const judgeCrash = (args, deps) => judgeWith({ issue: 929, exam: null, sceptic: null, prev: null, ...args }, deps);

test('judge: crashErrors: the contract example (#1234): a crash on today\'s version', async (t) => {
  const deps = await judgeEnv(t);
  const latest = crashRun(1, LATEST, ['x.toObject is not a function']);
  for (const check of [crashedCheck(1, latest), crashedCheck(1, latest, { latestRuns: [latest] })]) {
    const out = await judgeCrash({ rep: repOf(1), check }, deps);
    assert.equal(out.retry, true);
    assert.equal(out.reason, 'weak_test:crashed_latest:error,no_expected_from_issue');
    assert.deepEqual(out.crashErrors, ['x.toObject is not a function']);
    plain(out);
  }
});

test('judge: crashErrors: a crash on the reported version, and in another zone tried there', async (t) => {
  const deps = await judgeEnv(t);
  const reported = await judgeCrash({
    rep: repOf(1), check: checkOf(1), exam: examOf(1, { reported: crashRun(1, REPORTED, ['old boom']) }), sceptic: scepticOf(1),
  }, deps);
  assert.deepEqual(reported.crashErrors, ['old boom']);
  const zone = await judgeCrash({
    rep: repOf(1), check: checkOf(1), exam: examOf(1, { zoneRuns: [crashRun(1, REPORTED, ['zone boom'], { zone: 'Asia/Tokyo' })] }), sceptic: scepticOf(1),
  }, deps);
  assert.equal(zone.verdict, 'still_broken', 'the crash is not the cause');
  assert.deepEqual(zone.crashErrors, ['zone boom']);
});

test('judge: crashErrors: today\'s runs in order, then the reported run, then its other zones; each message once', async (t) => {
  const deps = await judgeEnv(t);
  const latest = repro(1, LATEST, 'failed_assertion');
  const check = {
    ...checkOf(1, true, latest),
    latestRuns: [
      crashRun(1, LATEST, ['today tokyo', 'shared'], { zone: 'Asia/Tokyo' }), crashRun(1, LATEST, ['today london'], { zone: 'Europe/London' }), latest,
    ],
  };
  const exam = examOf(1, {
    reported: crashRun(1, REPORTED, ['shared', 'reported']), zoneRuns: [crashRun(1, REPORTED, ['other zone', 'today london', 'other zone'])],
  });
  const out = await judgeCrash({ rep: repOf(1), check, exam, sceptic: scepticOf(1) }, deps);
  assert.deepEqual(out.crashErrors, ['today tokyo', 'shared', 'today london', 'reported', 'other zone']);
});

test('judge: crashErrors: kept beside another cause: a veto, a SonarQube rejection, the fork\'s ESLint', async (t) => {
  const deps = await judgeEnv(t);
  const latest = repro(1, LATEST, 'failed_assertion');
  const check = { ...checkOf(1, true, latest), latestRuns: [crashRun(1, LATEST, ['zone boom'], { zone: 'Asia/Tokyo' }), latest] };
  const base = { rep: repOf(1), check };
  const veto = await judgeCrash({ ...base, exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.') }, deps);
  assert.equal(veto.reason, 'sceptic_veto:Made up.');
  assert.equal(veto.retry, true);
  assert.deepEqual(veto.crashErrors, ['zone boom']);
  const sonar = await judgeCrash({ ...base, pr: openedPrOf(1), gate: failedGateOf(1) }, deps);
  assert.equal(sonar.reason, 'sonar_rejected:new_issues');
  assert.deepEqual(sonar.crashErrors, ['zone boom']);
  const lint = await judgeCrash({ ...base, pr: prOf(1, { ready: false, outcome: 'lint_failed', reason: 'fork_lint', lintFindings: [] }), gate: null }, deps);
  assert.equal(lint.reason, 'weak_test:fork_lint');
  assert.deepEqual(lint.crashErrors, ['zone boom']);
});

test('judge: crashErrors: assertion failures, and the failures of a run that did not crash, are left out', async (t) => {
  const deps = await judgeEnv(t);
  const mixed = crashRun(1, LATEST, ['boom']);
  mixed.failures.unshift({ name: 'a', kind: 'assertion', message: '1 !== 2' });
  const crashed = await judgeCrash({ rep: repOf(1), check: crashedCheck(1, mixed) }, deps);
  assert.deepEqual(crashed.crashErrors, ['boom']);
  const failed = { ...repro(1, LATEST, 'failed_assertion'), failures: [{ name: 'a', kind: 'assertion', message: '1 !== 2' }] };
  const out = await judgeCrash({ rep: repOf(1), check: checkOf(1, true, failed), exam: examOf(1, { latest: failed }), sceptic: scepticOf(1) }, deps);
  assert.deepEqual(out.crashErrors, []);
});

test('judge: crashErrors: [] when the crash left no message; a message is kept as recorded', async (t) => {
  const deps = await judgeEnv(t);
  for (const messages of [[], [''], [' \n\t ']]) {
    const out = await judgeCrash({ rep: repOf(1), check: crashedCheck(1, crashRun(1, LATEST, messages)) }, deps);
    assert.deepEqual(out.crashErrors, [], JSON.stringify(messages));
    assert.equal(out.retry, true);
  }
  const long = `a\n  b ${'x'.repeat(400)}`;
  const kept = await judgeCrash({ rep: repOf(1), check: crashedCheck(1, crashRun(1, LATEST, ['', long])) }, deps);
  assert.deepEqual(kept.crashErrors, [long]);
});

test('judge: crashErrors: [] for no proof and for an unsafe proof, which never ran', async (t) => {
  const deps = await judgeEnv(t);
  const noProof = await judgeCrash({ rep: repOf(1, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: null }, deps);
  assert.deepEqual(noProof.crashErrors, []);
  const unsafe = { ...checkOf(1, false, null), reasons: ['unsafe_proof:require_not_allowed'], latestRuns: [] };
  assert.deepEqual((await judgeCrash({ rep: repOf(1), check: unsafe }, deps)).crashErrors, []);
});

test('judge: crashErrors: an earlier attempt\'s outputs and errors are not used', async (t) => {
  const deps = await judgeEnv(t);
  const staleCheck = crashedCheck(1, crashRun(1, LATEST, ['old boom']));
  const staleExam = examOf(1, { reported: crashRun(1, REPORTED, ['old exam boom']) });
  const prev = await judgeCrash({ rep: repOf(1), check: staleCheck }, deps);
  assert.deepEqual(prev.crashErrors, ['old boom']);
  const noProof = await judgeCrash({
    rep: repOf(2, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: staleCheck, exam: staleExam, prev,
  }, deps);
  assert.deepEqual(noProof.crashErrors, []);
  const weak = await judgeCrash({ rep: repOf(2), check: checkOf(2, false), exam: staleExam, prev }, deps);
  assert.deepEqual(weak.crashErrors, []);
  const again = await judgeCrash({ rep: repOf(2), check: crashedCheck(2, crashRun(2, LATEST, ['new boom'])), exam: staleExam, prev }, deps);
  assert.deepEqual(again.crashErrors, ['new boom']);
});

// ---------- judgeStep: the PR and the gate ----------

test('judge: a test passed by SonarQube gives the verdict, with the PR, the gate, the zone and a gate run', async (t) => {
  const deps = await judgeEnv(t);
  const exam = examOf(1, { tz: 'America/New_York', zoneRuns: [repro(1, REPORTED, 'passed')] });
  const pr = openedPrOf(1);
  const gate = passedGateOf(1);
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr, gate, exam, sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(out.final, true);
  assert.equal(out.verdict, 'still_broken');
  assert.equal(out.reason, 'fails_today');
  assert.equal(out.tz, 'America/New_York');
  assert.deepEqual(out.pr, { number: 14, url: pr.url, headSha: SHA, outcome: 'opened' });
  assert.deepEqual(out.gate, { outcome: 'passed', reason: 'ok', rules: [], issueCount: 0 });
  assert.deepEqual(out.sonarFindings, []);
  assert.deepEqual(out.runs, [
    {
      kind: 'attempt', attempt: 1, proof: 'written', reason: 'fails_today', retry: false,
      sceptic: { skipped: false, mistakenReport: false, veto: false, reason: 'Faithful.' },
    },
    { kind: 'gate', attempt: 1, outcome: 'passed', reason: 'ok', rules: [] },
    exam.reported,
    exam.latest,
    ...exam.zoneRuns,
  ]);
  plain(out);
});

test('judge: no ready open_pr output of this attempt is cause pr_failed:missing (unsettled)', async (t) => {
  const deps = await judgeEnv(t);
  for (const pr of [null, undefined]) {
    const first = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr, gate: null, exam: null, sceptic: null, prev: null }, deps);
    assert.equal(first.reason, 'pr_failed:missing');
    assert.equal(first.retry, true);
    assert.equal(first.final, false);
    assert.equal(first.verdict, null);
    assert.equal(first.pr, null);
    assert.equal(first.gate, null);
    assert.equal(first.tz, null);
    assert.deepEqual(first.sonarFindings, []);
    assert.deepEqual(first.notFound, []);
    assert.deepEqual(first.runs[0], { kind: 'attempt', attempt: 1, proof: 'written', reason: 'pr_failed:missing', retry: true, sceptic: null });
    assert.equal(first.summary, 'retry pr_failed:missing');
  }
  const prev = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: null, gate: null, exam: null, sceptic: null, prev: null }, deps);
  const second = await judgeWith({
    issue: 929, rep: repOf(2), check: checkOf(2), pr: openedPrOf(1), gate: passedGateOf(1), exam: examOf(1), sceptic: scepticOf(1), prev,
  }, deps);
  assert.equal(second.reason, 'pr_failed:missing', 'a PR of attempt 1 is missing on attempt 2');
  assert.equal(second.final, true);
  assert.equal(second.retry, false);
  assert.equal(second.verdict, 'could_not_reproduce');
});

test('judge: a PR that is not ready gives pr_failed:<its reason>', async (t) => {
  const deps = await judgeEnv(t);
  const pr = prOf(1, { ready: false, outcome: 'refused', reason: 'secrets_scan:test/nightshift/issue-929.test.js' });
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr, gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.reason, 'pr_failed:secrets_scan:test/nightshift/issue-929.test.js');
  assert.equal(out.retry, true);
  assert.equal(out.verdict, null);
  assert.equal(out.pr, null, 'a PR that is not ready is not a published PR');
  const converted = prOf(1, { ready: false, outcome: 'not_converted', reason: 'fork_test:fs' });
  const out2 = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: converted, gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out2.reason, 'pr_failed:fork_test:fs');
  assert.ok(Math.abs(out2.totalCostUsd - 0.2) < 1e-9);
});

test('judge: a weak test beats a missing PR; no proof beats both', async (t) => {
  const deps = await judgeEnv(t);
  const weak = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1, false), pr: null, gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(weak.reason, 'weak_test:expected_not_in_issue');
  const none = await judgeWith({ issue: 929, rep: repOf(1, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: null, pr: null, gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(none.reason, 'no_proof:exit_143');
});

test('judge: a gate that did not pass gives sonar_rejected:<its reason> and carries the findings', async (t) => {
  const deps = await judgeEnv(t);
  const pr = openedPrOf(1);
  const gate = failedGateOf(1);
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr, gate, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.reason, 'sonar_rejected:new_issues');
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.verdict, null);
  assert.deepEqual(out.sonarFindings, FINDINGS);
  assert.deepEqual(out.pr, { number: 14, url: pr.url, headSha: SHA, outcome: 'opened' });
  assert.deepEqual(out.gate, { outcome: 'failed', reason: 'new_issues', rules: ['javascript:S2699'], issueCount: 1 });
  assert.deepEqual(out.notFound, []);
  assert.equal(out.tz, null);
  assert.equal(out.runs[0].reason, 'sonar_rejected:new_issues');
  assert.equal(out.runs[0].retry, true);
  assert.deepEqual(out.runs[1], { kind: 'gate', attempt: 1, outcome: 'failed', reason: 'new_issues', rules: ['javascript:S2699'] });
  assert.equal(out.summary, 'retry sonar_rejected:new_issues');
  plain(out);
});

test('judge: a gate timeout is sonar_timeout, not a rejection, with no findings', async (t) => {
  const deps = await judgeEnv(t);
  const gate = gateOf(1, { ok: false, outcome: 'timeout', reason: 'gate_timeout', findings: [], rules: [] });
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: openedPrOf(1), gate, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.reason, 'sonar_timeout');
  assert.equal(out.retry, true);
  assert.deepEqual(out.sonarFindings, []);
  assert.equal(out.gate.outcome, 'timeout');
  const last = await judgeWith({
    issue: 929, rep: repOf(2), check: checkOf(2), pr: openedPrOf(2), gate: { ...gate, attempt: 2 }, exam: null, sceptic: null, prev: out,
  }, deps);
  assert.deepEqual([last.final, last.verdict, last.reason], [true, 'could_not_reproduce', 'sonar_timeout']);
});

test('judge: a missing or stale gate output is sonar_rejected:missing', async (t) => {
  const deps = await judgeEnv(t);
  const missing = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: openedPrOf(1), gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(missing.reason, 'sonar_rejected:missing');
  assert.equal(missing.retry, true);
  assert.equal(missing.gate, null);
  assert.deepEqual(missing.sonarFindings, []);
  const prev = missing;
  const stale = await judgeWith({
    issue: 929, rep: repOf(2), check: checkOf(2), pr: openedPrOf(2), gate: passedGateOf(1), exam: examOf(2), sceptic: scepticOf(2), prev,
  }, deps);
  assert.equal(stale.reason, 'sonar_rejected:missing', 'a gate output of attempt 1 does not count on attempt 2');
  assert.equal(stale.final, true);
  assert.equal(stale.verdict, 'could_not_reproduce');
});

test('judge: sonar_rejected on attempt 2 is final could_not_reproduce and keeps its findings', async (t) => {
  const deps = await judgeEnv(t);
  const prev = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: openedPrOf(1), gate: failedGateOf(1), exam: null, sceptic: null, prev: null }, deps);
  const out = await judgeWith({
    issue: 929, rep: repOf(2), check: checkOf(2), pr: openedPrOf(2), gate: failedGateOf(2), exam: null, sceptic: null, prev,
  }, deps);
  assert.equal(out.final, true);
  assert.equal(out.retry, false);
  assert.equal(out.verdict, 'could_not_reproduce');
  assert.equal(out.reason, 'sonar_rejected:new_issues');
  assert.deepEqual(out.sonarFindings, FINDINGS);
  assert.ok(Math.abs(out.totalCostUsd - 0.4) < 1e-9, String(out.totalCostUsd));
  assert.deepEqual(out.runs.slice(0, prev.runs.length), prev.runs);
});

test('judge: a skipped gate (gate off) counts as passed: the verdict is decided', async (t) => {
  const deps = await judgeEnv(t);
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: prOf(1), gate: gateOf(1), exam: examOf(1), sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(out.final, true);
  assert.equal(out.verdict, 'still_broken');
});

// ---------- judgeStep: notFound ----------

test('judge: the contract example (#1137): notFound holds the values check_test did not find', async (t) => {
  const deps = await judgeEnv(t);
  const check = {
    ...checkOf(1, false),
    reasons: ['expected_not_in_issue'],
    checked: [{ method: 'equal', value: '37 months', found: false }, { method: 'equal', value: 37, found: true }],
  };
  const out = await judgeWith({ issue: 1137, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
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
  const out = await judgeWith({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(out.notFound, ['b', 3, 'a', 0]);
});

test('judge: notFound keeps true and false, each once, in order', async (t) => {
  const deps = await judgeEnv(t);
  const check = {
    ...checkOf(1, false),
    checked: [
      { method: 'equal', value: false, found: false },
      { method: 'equal', value: 31, found: false },
      { method: 'equal', value: true, found: false },
      { method: 'strictEqual', value: false, found: false },
      { method: 'equal', value: 'true', found: false },
    ],
  };
  const out = await judgeWith({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(out.notFound, [false, 31, true, 'true']);
  plain(out);
});

test('judge: notFound is [] when expected_not_in_issue is not among the weak reasons', async (t) => {
  const deps = await judgeEnv(t);
  const check = {
    ...checkOf(1, false),
    reasons: ['unsafe_proof:require_not_allowed'],
    checked: [{ method: 'equal', value: 'x', found: false }],
  };
  const out = await judgeWith({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.retry, true);
  assert.deepEqual(out.notFound, []);
});

test('judge: notFound is [] for a weak test whose checked values were all found', async (t) => {
  const deps = await judgeEnv(t);
  const check = { ...checkOf(1, false), checked: [{ method: 'equal', value: 37, found: true }] };
  const out = await judgeWith({ issue: 929, rep: repOf(1), check, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(out.notFound, []);
});

test('judge: notFound is [] when check_test was ok, for a final verdict, a veto and no proof', async (t) => {
  const deps = await judgeEnv(t);
  const okCheck = { ...checkOf(1), checked: [{ method: 'equal', value: 'x', found: false }] };
  const final = await judgeWith({ issue: 929, rep: repOf(1), check: okCheck, exam: examOf(1), sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(final.final, true);
  assert.deepEqual(final.notFound, []);
  const veto = await judgeWith({ issue: 929, rep: repOf(1), check: okCheck, exam: examOf(1), sceptic: scepticOf(1, true, 'Made up.'), prev: null }, deps);
  assert.equal(veto.retry, true);
  assert.deepEqual(veto.notFound, []);
  const noProof = await judgeWith({ issue: 929, rep: repOf(1, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: null, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(noProof.notFound, []);
});

test('judge: a stale check_test of the last attempt gives no notFound', async (t) => {
  const deps = await judgeEnv(t);
  const staleCheck = { ...checkOf(1, false), checked: [{ method: 'equal', value: '37 months', found: false }] };
  const first = await judgeWith({ issue: 929, rep: repOf(1), check: staleCheck, exam: null, sceptic: null, prev: null }, deps);
  assert.deepEqual(first.notFound, ['37 months']);
  const out = await judgeWith({
    issue: 929, rep: repOf(2, { outcome: 'no_proof', reason: 'exit_143', proofFile: null }), check: staleCheck, exam: null, sceptic: null, prev: first,
  }, deps);
  assert.equal(out.final, true);
  assert.deepEqual(out.notFound, []);
});

test('judge: a weak test needs no Sceptic output (no TypeError)', async (t) => {
  const deps = await judgeEnv(t);
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1, false), exam: null, sceptic: null, prev: null }, deps);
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
  assert.equal(record.nightId, env.config.nightId);
  assert.equal(record.updatedAt, new Date(NOW).toISOString());
});

test('clerk: a later night never overwrites an earlier night\'s record', async (t) => {
  const env = await setup(t, { issues: { 1: featureIssue(1) } });
  const scout = await scoutStep({ issue: 1 }, env.deps);
  await clerkStep({ issue: 1, scout, judge: null }, env.deps);
  const file = path.join(env.root, 'runs', 'ledger', NIGHT_ID, '1.json');
  const before = await readFile(file, 'utf8');

  const later = createStepDeps({ config: { ...env.rawConfig, nightId: 'trial-1' }, tools: env.tools, now: () => NOW + 1000 });
  await clerkStep({ issue: 1, scout, judge: null }, later);
  assert.equal(await readFile(file, 'utf8'), before);
  assert.equal((await readRecord({ dir: path.join(env.root, 'runs', 'ledger', 'trial-1'), issue: 1 })).nightId, 'trial-1');
  assert.deepEqual(readdirSync(path.join(env.root, 'runs', 'ledger')).sort(), [NIGHT_ID, 'trial-1'], 'no file directly under the root');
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
    outcome: 'recorded', issue: 929, verdict: 'already_fixed', reason: 'fixed_by_version', proofFile: 'runs/proofs/night-2026-12-20/929.test.cjs',
    totalCostUsd: 0.31, summary: 'recorded already_fixed fixed_by_version',
  });
  assert.equal(await readFile(path.join(env.root, 'runs', 'proofs', 'night-2026-12-20', '929.test.cjs'), 'utf8'), proofSource('good'));
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
  assert.equal(record.title, bugIssue(929).title);
  assert.equal(record.verdict, 'already_fixed');
  assert.equal(record.reason, 'fixed_by_version');
  assert.equal(record.proofFile, 'runs/proofs/night-2026-12-20/929.test.cjs');
  assert.equal(record.tz, 'UTC');
  assert.deepEqual(record.versions, { reported: REPORTED, latest: LATEST, fix: '1.10.5' });
  assert.deepEqual(record.runs, [{ kind: 'attempt', attempt: 1 }, { kind: 'level', level: 'version', note: VERSION_LEVEL_NOTE }]);
  assert.equal(record.commit, null);
  assert.equal(record.failingLine, null);
  assert.equal(record.duplicateOf, null);
  assert.equal(record.costUsd, 0.31);
  assert.equal(record.nightId, env.config.nightId, 'the night that wrote the record');
  assert.equal(record.nightId, 'night-2026-12-20');
  assert.deepEqual(record.gate, { mode: 'skipped' }, 'gate off');
  const write = env.calls.writeRecord[0];
  assert.equal(write.dir, env.config.ledgerDir);

  await clerkStep({ issue: 929, scout, judge }, env.deps);
  assert.deepEqual(readdirSync(env.config.ledgerDir), ['929.json']);
});

/** A final judge output for the clerk tests (its proof is the real one the Reproducer wrote). */
function finalJudge(rep, extra = {}) {
  return {
    attempt: 1, retry: false, final: true, verdict: 'already_fixed', reason: 'fixed_by_version', fixVersion: '1.10.5', duplicateOf: null,
    proofFile: rep.proofFile, totalCostUsd: 0.31, runs: [{ kind: 'attempt', attempt: 1 }], summary: 's', ...extra,
  };
}

test('nightProofPath: the contract example, built from a temp root', () => {
  const root = path.join(os.tmpdir(), 'still broken repo');
  const out = nightProofPath(root, 'night-2026-12-21', 929);
  assert.equal(out.file, path.join(root, 'runs', 'proofs', 'night-2026-12-21', '929.test.cjs'));
  assert.equal(out.relative, 'runs/proofs/night-2026-12-21/929.test.cjs');
  assert.ok(path.isAbsolute(out.file));
});

test('nightProofPath: a relative root, an invalid nightId and a bad issue are TypeErrors', () => {
  const root = path.join(os.tmpdir(), 'still broken repo');
  assert.throws(() => nightProofPath('relative/root', 'night-2026-12-21', 929), { name: 'TypeError', message: 'root must be an absolute path' });
  assert.throws(() => nightProofPath(root, 'a/b', 929), { name: 'TypeError', message: 'invalid nightId: a/b' });
  for (const bad of [0, -1, 1.5, '929', NaN, null]) {
    assert.throws(() => nightProofPath(root, 'night-2026-12-21', bad), TypeError, `issue ${bad}`);
  }
});

test('clerk: the proof lands under runs/proofs/<nightId>, proofs/ is untouched, no temp file is left', async (t) => {
  const env = await setup(t);
  const seeded = path.join(env.root, 'proofs', 'keep.test.cjs');
  await mkdir(path.join(env.root, 'proofs'), { recursive: true });
  await writeFile(seeded, 'committed proof');
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const out = await clerkStep({ issue: 929, scout, judge: finalJudge(rep) }, env.deps);
  const dir = path.join(env.root, 'runs', 'proofs', 'night-2026-12-20');
  assert.equal(out.proofFile, 'runs/proofs/night-2026-12-20/929.test.cjs');
  assert.equal(await readFile(path.join(dir, '929.test.cjs'), 'utf8'), proofSource('good'));
  assert.deepEqual(readdirSync(dir), ['929.test.cjs'], 'no .tmp file left');
  assert.deepEqual(readdirSync(path.join(env.root, 'proofs')), ['keep.test.cjs']);
  assert.equal(await readFile(seeded, 'utf8'), 'committed proof');
  assert.ok(!existsSync(path.join(env.root, 'proofs', '929.test.cjs')));
});

test('clerk: proofs without a proofFile are recorded with proofFile null and no file', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const out = await clerkStep({ issue: 929, scout, judge: finalJudge(rep, { proofFile: null }) }, env.deps);
  assert.equal(out.proofFile, null);
  assert.ok(!existsSync(path.join(env.root, 'proofs')));
});

for (const [verdict, extra] of [
  ['still_broken', {}], ['could_not_reproduce', {}], ['duplicate', { duplicateOf: 100 }],
]) {
  test(`clerk: a ${verdict} record gets no level run`, async (t) => {
    const env = await setup(t);
    const scout = await scoutStep({ issue: 929 }, env.deps);
    const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
    await clerkStep({ issue: 929, scout, judge: finalJudge(rep, { verdict, reason: 'x', fixVersion: null, ...extra }) }, env.deps);
    const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
    assert.equal(record.verdict, verdict);
    assert.deepEqual(record.runs, [{ kind: 'attempt', attempt: 1 }]);
    assert.equal(record.sameFixAs, null);
  });
}

test('clerk: two nights write two proof files that do not overwrite each other', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const other = createStepDeps({ config: baseConfig(env.root, { nightId: 'night-2026-12-21' }), tools: env.tools, now: () => NOW });
  await clerkStep({ issue: 929, scout, judge: finalJudge(rep) }, env.deps);
  const out2 = await clerkStep({ issue: 929, scout, judge: finalJudge(rep) }, other);
  assert.equal(out2.proofFile, 'runs/proofs/night-2026-12-21/929.test.cjs');
  const a = path.join(env.root, 'runs', 'proofs', 'night-2026-12-20', '929.test.cjs');
  const b = path.join(env.root, 'runs', 'proofs', 'night-2026-12-21', '929.test.cjs');
  assert.equal(await readFile(a, 'utf8'), proofSource('good'));
  assert.equal(await readFile(b, 'utf8'), proofSource('good'));
  assert.deepEqual(readdirSync(path.join(env.root, 'runs', 'proofs')).sort(), ['night-2026-12-20', 'night-2026-12-21']);
});

test('clerk: the record\'s tz is the Examiner\'s zone (judge.tz) when set, else the scout\'s', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  await clerkStep({ issue: 929, scout, judge: finalJudge(rep, { tz: 'America/New_York' }) }, env.deps);
  assert.equal((await readRecord({ dir: env.config.ledgerDir, issue: 929 })).tz, 'America/New_York');
  await clerkStep({ issue: 929, scout, judge: finalJudge(rep, { tz: null }) }, env.deps);
  assert.equal((await readRecord({ dir: env.config.ledgerDir, issue: 929 })).tz, 'UTC');
});

test('clerk: with the gate on the record\'s gate field holds the test PR, the SonarQube verdict, the merge and the coverage', async (t) => {
  const env = await gateEnv(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const pr = { number: 14, url: 'https://github.com/fork/dayjs/pull/14', headSha: SHA, outcome: 'opened' };
  const sonar = { outcome: 'passed', reason: 'ok', rules: [], issueCount: 0 };
  const judge = finalJudge(rep, { pr, gate: sonar });
  const publish = {
    outcome: 'merged', reason: null, merge: { outcome: 'merged', reason: null }, coverage: { before: 99.1, after: 99.3, change: 0.2 },
    summary: 'merged #14',
  };
  const out = await clerkStep({ issue: 929, scout, judge, publish }, env.deps);
  assert.equal(out.outcome, 'recorded');
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
  assert.deepEqual(record.gate, {
    mode: 'sonar', testPr: pr, sonar, merge: { outcome: 'merged', reason: null }, coverage: { before: 99.1, after: 99.3, change: 0.2 },
    publish: 'merged',
  });
  assert.equal(record.verdict, 'already_fixed');
});

test('clerk: with the gate on and no publish output the merge, coverage and publish are null', async (t) => {
  const env = await gateEnv(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const judge = finalJudge(rep, { verdict: 'could_not_reproduce', reason: 'pr_failed:missing', fixVersion: null, pr: null, gate: null });
  await clerkStep({ issue: 929, scout, judge }, env.deps);
  const record = await readRecord({ dir: env.config.ledgerDir, issue: 929 });
  assert.deepEqual(record.gate, { mode: 'sonar', testPr: null, sonar: null, merge: null, coverage: null, publish: null });
  await clerkStep({ issue: 929, scout, judge, publish: null }, env.deps);
  assert.deepEqual((await readRecord({ dir: env.config.ledgerDir, issue: 929 })).gate, record.gate);
});

test('clerk: with the gate off the record says mode skipped, whatever publish holds', async (t) => {
  const env = await setup(t);
  const scout = await scoutStep({ issue: 929 }, env.deps);
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  const publish = { outcome: 'none', reason: 'gate_off', merge: null, coverage: null, summary: 'none gate_off' };
  await clerkStep({ issue: 929, scout, judge: finalJudge(rep), publish }, env.deps);
  assert.deepEqual((await readRecord({ dir: env.config.ledgerDir, issue: 929 })).gate, { mode: 'skipped' });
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

// ---------------------------------------------------------------------------
// openPrStep
// ---------------------------------------------------------------------------

const FORK_PATH = 'test/nightshift/issue-929.test.js';

test('open_pr: gate off → ready, skipped, nothing converted or published', async (t) => {
  const env = await setup(t);
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.deepEqual(out, {
    attempt: 1, ready: true, outcome: 'skipped', number: null, url: null, headSha: null, branch: null, path: null,
    zone: null, lintFindings: [], reason: 'gate_off', summary: 'skipped gate_off',
  });
  assert.equal(env.count('toForkTest'), 0);
  assert.equal(env.count('lintForkTest'), 0);
  assert.equal(env.count('openPr'), 0);
  plain(out);
});

test('open_pr: converts the proof, writes it in the worktree and opens the test PR', async (t) => {
  const run = async () => ({ code: 0, stdout: '', stderr: '' });
  const chainHead = () => ({ index: 7, hash: 'ab12' });
  const env = await gateEnv(t, {}, {}, { chainHead, run });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.deepEqual(out, {
    attempt: 1, ready: true, outcome: 'opened', number: 14, url: 'https://github.com/fork/dayjs/pull/14', headSha: HEAD_SHA,
    branch: 'nightshift/issue-929-test', path: FORK_PATH, zone: 'UTC', lintFindings: [], reason: null,
    summary: `opened #14 ${HEAD_SHA.slice(0, 12)}`,
  });
  plain(out);
  assert.equal(env.calls.toForkTest[0].issue, 929);
  assert.equal(env.calls.toForkTest[0].source, proofSource('good'));
  assert.equal(env.calls.toForkTest[0].tz, 'UTC');
  assert.equal(env.count('lintForkTest'), 1);
  const lint = env.calls.lintForkTest[0];
  assert.equal(lint.text, `// converted\n${proofSource('good')}`);
  assert.equal(lint.path, FORK_PATH);
  assert.equal(lint.forkDir, env.config.forkDir);
  assert.equal(lint.nodeExe, env.config.nodeExe);
  assert.equal(lint.run, run);
  const dir = path.join(env.config.workRoot, 'issue-929');
  assert.equal(await readFile(path.join(dir, ...FORK_PATH.split('/')), 'utf8'), `// converted\n${proofSource('good')}`);
  assert.equal(env.count('openPr'), 1);
  const call = env.calls.openPr[0];
  assert.equal(call.issue, 929);
  assert.equal(call.kind, 'test');
  assert.equal(call.worktree, dir);
  assert.deepEqual(call.paths, [FORK_PATH]);
  assert.equal(call.title, 'test: reproduce dayjs issue 929 (Still Broken?)');
  assert.equal(call.body, buildPrBody({ issue: 929, kind: 'test', summary: check.summary, chainHead: { index: 7, hash: 'ab12' } }));
  assert.ok(call.body.includes('Audit chain: entry 7, hash `ab12`.'));
  assert.equal(call.tirionExe, env.config.tirionExe);
  assert.equal(call.token, 'gh-token');
  assert.equal(call.fetch, env.config.fetch);
  assert.equal(call.forkRepo, env.config.forkRepo);
  assert.equal(call.run, run);
});

test('open_pr: without a chain head the body says so', async (t) => {
  const env = await gateEnv(t);
  const { scout, rep, check } = await through(env, 'check_test');
  await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(env.calls.openPr[0].body, buildPrBody({ issue: 929, kind: 'test', summary: check.summary, chainHead: null }));
  assert.ok(env.calls.openPr[0].body.includes('Audit chain: not recorded.'));
});

test('open_pr: a proof that cannot be converted is not_converted and nothing is opened', async (t) => {
  const env = await gateEnv(t, { toForkTest: () => ({ ok: false, reason: 'require_not_allowed', module: 'fs' }) });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'not_converted');
  assert.equal(out.reason, 'fork_test:fs');
  assert.equal(out.summary, 'not_converted fork_test:fs');
  assert.equal(out.number, null);
  assert.equal(out.url, null);
  assert.equal(out.headSha, null);
  assert.equal(env.count('openPr'), 0);
  plain(out);
});

test('open_pr: a refused PR is not ready; an updated or already merged one is', async (t) => {
  const refused = { outcome: 'refused', reason: `secrets_scan:${FORK_PATH}`, number: null, url: null, headSha: null, baseSha: null, branch: 'nightshift/issue-929-test', summary: `refused secrets_scan:${FORK_PATH}` };
  const env = await gateEnv(t, { openPr: () => refused });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, `secrets_scan:${FORK_PATH}`);
  assert.equal(out.number, null);
  assert.equal(out.summary, refused.summary);

  for (const outcome of ['updated', 'merged_already']) {
    const answer = { outcome, reason: null, number: 14, url: 'https://github.com/fork/dayjs/pull/14', headSha: HEAD_SHA, baseSha: null, branch: 'nightshift/issue-929-test', summary: `${outcome} #14 ${HEAD_SHA.slice(0, 12)}` };
    const env2 = await gateEnv(t, { openPr: () => answer });
    const steps = await through(env2, 'check_test');
    const out2 = await openPrStep({ issue: 929, ...steps }, env2.deps);
    assert.equal(out2.ready, true, outcome);
    assert.equal(out2.outcome, outcome);
    assert.equal(out2.number, 14);
    assert.equal(out2.headSha, HEAD_SHA);
    assert.equal(out2.summary, answer.summary);
  }
});

test('open_pr: openPr errors pass through (the step\'s retry runs it again)', async (t) => {
  const env = await gateEnv(t, { openPr: () => { throw new Error('github_unauthorized:401'); } });
  const { scout, rep, check } = await through(env, 'check_test');
  await assert.rejects(openPrStep({ issue: 929, scout, rep, check }, env.deps), /github_unauthorized:401/);
});

test('open_pr: wiring bugs are TypeErrors', async (t) => {
  const env = await gateEnv(t);
  const { scout, rep, check } = await through(env, 'check_test');
  await assert.rejects(openPrStep({ issue: 0, scout, rep, check }, env.deps), TypeError);
  await assert.rejects(openPrStep({ issue: 929, scout, rep: { ...rep, attempt: 0 }, check }, env.deps), TypeError);
  await assert.rejects(openPrStep({ issue: 929, scout, rep }, env.deps), TypeError);
  await assert.rejects(openPrStep({ issue: 929, scout, rep, check: null }, env.deps), TypeError);
  await assert.rejects(openPrStep({ issue: 929, scout, rep, check: { ...check, attempt: 2 } }, env.deps), TypeError);
  await assert.rejects(openPrStep({ issue: 929, scout, rep, check: { ...check, ok: false } }, env.deps), TypeError);
  assert.equal(env.count('openPr'), 0);
});

// ---------- open_pr: the verdict zone ----------

/** zonedExamEnv with the gate on: a scout with `zones`, runRepro answering `outcomes(version, tz)` (null: the fake's default). */
async function zonedPrEnv(t, outcomes, zones = NY_FIRST, scenario = {}) {
  const env = await gateEnv(t, scenario);
  const scout = { ...(await scoutStep({ issue: 929 }, env.deps)), zones };
  const base = env.tools.runRepro;
  env.tools.runRepro = async (input) => {
    const run = await base(input);
    const outcome = outcomes(input.expectedVersion, input.tz);
    return outcome ? makeRun(input.expectedVersion, outcome, GOOD_EXPECTED, input.tz) : run;
  };
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools, now: () => NOW });
  const rep = await reproducerStep({ issue: 929, scout, judge: null }, deps, {});
  const check = await checkTestStep({ issue: 929, scout, rep }, deps);
  assert.equal(check.ok, true);
  return { env, deps, scout, rep, check };
}

test('open_pr: the first zone failing on the reported version is the zone, passed to toForkTest', async (t) => {
  const { env, deps, scout, rep, check } = await zonedPrEnv(t, (v, tz) => (v === REPORTED && tz === 'UTC' ? 'passed' : null));
  assert.equal(scout.tz, 'UTC');
  const out = await openPrStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(out.zone, 'America/New_York');
  assert.equal(out.ready, true);
  assert.equal(out.outcome, 'opened');
  assert.equal(env.calls.toForkTest[0].tz, 'America/New_York');
  assert.deepEqual(reportedCalls(env), ['America/New_York'], 'the first failing zone ends the loop');
  assert.ok(env.calls.installVersion.some((c) => c.version === REPORTED), 'the reported version is installed');
  plain(out);
});

test('open_pr: a later zone failing wins over an earlier passing one', async (t) => {
  const { env, deps, scout, rep, check } = await zonedPrEnv(t, (v, tz) => (v === REPORTED && tz === 'America/New_York' ? 'passed' : null));
  const out = await openPrStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(out.zone, 'UTC');
  assert.equal(env.calls.toForkTest[0].tz, 'UTC');
  assert.deepEqual(reportedCalls(env), ['America/New_York', 'UTC']);
});

test('open_pr: no zone failing on the reported version → the base zone scout.tz', async (t) => {
  const { env, deps, scout, rep, check } = await zonedPrEnv(t, (v) => (v === REPORTED ? 'passed' : null));
  const out = await openPrStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(out.zone, scout.tz);
  assert.equal(env.calls.toForkTest[0].tz, scout.tz);
  assert.deepEqual(reportedCalls(env), ['America/New_York', 'UTC'], 'every zone was tried');
});

test('open_pr: reported equals latest → check_test\'s latestRuns pick the zone, nothing runs again', async (t) => {
  const { env, deps, scout, rep, check } = await zonedPrEnv(t, (v, tz) => (tz === 'UTC' ? 'passed' : null));
  const runs = env.count('runRepro');
  const out = await openPrStep({ issue: 929, scout: { ...scout, reportedVersion: LATEST }, rep, check }, deps);
  assert.equal(env.count('runRepro'), runs, 'nothing is run again');
  assert.equal(out.zone, 'America/New_York');
  assert.equal(env.calls.toForkTest[0].tz, 'America/New_York');
});

test('open_pr: the reported version not installing → the base zone, no throw', async (t) => {
  const { env, deps, scout, rep, check } = await zonedPrEnv(t, () => null, NY_FIRST, { installs: { [REPORTED]: 'not_found' } });
  const out = await openPrStep({ issue: 929, scout, rep, check }, deps);
  assert.equal(out.zone, 'UTC');
  assert.equal(env.calls.toForkTest[0].tz, 'UTC');
  assert.deepEqual(reportedCalls(env), []);
  assert.equal(out.outcome, 'opened');
});

// ---------- open_pr: the fork's lint ----------

/** A converted file whose proof starts at line 5 (four code-written head lines). */
const headedForkTest = (input) => ({
  ok: true, path: `test/nightshift/issue-${input.issue}.test.js`, text: `h1\nh2\nh3\n\n${input.source}`, bodyStartLine: 5,
});
const lintError = (rule, line, message = `${rule} broke`) => ({ rule, line, column: 3, message });

test('open_pr: errors left by the fork\'s ESLint are lint_failed, line-mapped into the proof, and nothing is opened', async (t) => {
  const errors = [
    lintError('no-unused-vars', 8, "'x' is assigned a value but never used."),
    lintError('semi', 2),
    lintError('indent', 5),
    lintError('parse_error', null),
  ];
  const env = await gateEnv(t, { toForkTest: headedForkTest, lintForkTest: (input) => ({ ok: false, text: input.text, fixed: true, errors }) });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'lint_failed');
  assert.equal(out.reason, 'fork_lint');
  assert.equal(out.zone, 'UTC');
  assert.deepEqual(out.lintFindings, [
    { rule: 'no-unused-vars', line: 4, message: "'x' is assigned a value but never used." },
    { rule: 'semi', line: null, message: 'semi broke' },
    { rule: 'indent', line: 1, message: 'indent broke' },
    { rule: 'parse_error', line: null, message: 'parse_error broke' },
  ]);
  assert.equal(out.summary, 'lint_failed fork_lint:no-unused-vars,semi,indent,parse_error');
  assert.equal(out.number, null);
  assert.equal(out.url, null);
  assert.equal(out.headSha, null);
  assert.equal(env.count('openPr'), 0);
  assert.equal(existsSync(path.join(env.config.workRoot, 'issue-929', ...FORK_PATH.split('/'))), false, 'no file written');
  plain(out);
});

test('open_pr: lintFindings keeps the first 10 errors', async (t) => {
  const errors = Array.from({ length: 12 }, (_, i) => lintError(`rule-${i}`, 5 + i));
  const env = await gateEnv(t, { toForkTest: headedForkTest, lintForkTest: (input) => ({ ok: false, text: input.text, fixed: false, errors }) });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(out.outcome, 'lint_failed');
  assert.deepEqual(out.lintFindings, errors.slice(0, 10).map((e, i) => ({ rule: e.rule, line: 1 + i, message: e.message })));
});

test('open_pr: the file written and published is the formatted text', async (t) => {
  const env = await gateEnv(t, { lintForkTest: () => ({ ok: true, text: 'formatted by eslint\n', fixed: true, errors: [] }) });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(out.outcome, 'opened');
  assert.deepEqual(out.lintFindings, []);
  const file = path.join(env.config.workRoot, 'issue-929', ...FORK_PATH.split('/'));
  assert.equal(await readFile(file, 'utf8'), 'formatted by eslint\n');
  assert.equal(env.count('openPr'), 1);
});

test('open_pr: a proof that cannot be converted is not linted', async (t) => {
  const env = await gateEnv(t, { toForkTest: () => ({ ok: false, reason: 'require_not_allowed', module: 'fs' }) });
  const { scout, rep, check } = await through(env, 'check_test');
  const out = await openPrStep({ issue: 929, scout, rep, check }, env.deps);
  assert.equal(out.outcome, 'not_converted');
  assert.deepEqual(out.lintFindings, []);
  assert.equal(env.count('lintForkTest'), 0);
});

test('open_pr: lintForkTest errors pass through and nothing is opened', async (t) => {
  const env = await gateEnv(t, { lintForkTest: () => { throw new Error('eslint_failed:2:Oops! Something went wrong.'); } });
  const { scout, rep, check } = await through(env, 'check_test');
  await assert.rejects(openPrStep({ issue: 929, scout, rep, check }, env.deps), /eslint_failed:2:/);
  assert.equal(env.count('openPr'), 0);
});

test('proofLintFindings: first 10, { rule, line, message }, line counted in the proof or null', () => {
  const errors = [lintError('a', 3), lintError('b', 2), lintError('c', null), lintError('d', 10)];
  assert.deepEqual(proofLintFindings(errors, 3), [
    { rule: 'a', line: 1, message: 'a broke' },
    { rule: 'b', line: null, message: 'b broke' },
    { rule: 'c', line: null, message: 'c broke' },
    { rule: 'd', line: 8, message: 'd broke' },
  ]);
  const many = Array.from({ length: 15 }, (_, i) => lintError(`r${i}`, 24 + i));
  const out = proofLintFindings(many, 24);
  assert.equal(out.length, 10);
  assert.deepEqual(out.map((f) => f.line), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(proofLintFindings([], 3), []);
  plain(out);
});

// ---------- judge and reproducer: the fork's lint ----------

const LINT_FINDINGS = [{ rule: 'no-unused-vars', line: 4, message: "'x' is assigned a value but never used." }];
const lintFailedPrOf = (attempt) => prOf(attempt, {
  ready: false, outcome: 'lint_failed', reason: 'fork_lint', zone: 'UTC', lintFindings: LINT_FINDINGS,
  summary: 'lint_failed fork_lint:no-unused-vars',
});

test('judge: an open_pr that is lint_failed is weak_test:fork_lint (unsettled) and copies its lintFindings', async (t) => {
  const deps = await judgeEnv(t);
  const out = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: lintFailedPrOf(1), gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.reason, 'weak_test:fork_lint');
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.verdict, null);
  assert.deepEqual(out.lintFindings, LINT_FINDINGS);
  assert.deepEqual(out.sonarFindings, []);
  assert.deepEqual(out.notFound, []);
  assert.equal(out.pr, null);
  assert.equal(out.tz, null);
  assert.deepEqual(out.runs[0], { kind: 'attempt', attempt: 1, proof: 'written', reason: 'weak_test:fork_lint', retry: true, sceptic: null });
  assert.equal(out.summary, 'retry weak_test:fork_lint');
  plain(out);

  const second = await judgeWith({ issue: 929, rep: repOf(2), check: checkOf(2), pr: lintFailedPrOf(2), gate: null, exam: null, sceptic: null, prev: out }, deps);
  assert.equal(second.reason, 'weak_test:fork_lint');
  assert.equal(second.final, true);
  assert.equal(second.retry, false);
  assert.equal(second.verdict, 'could_not_reproduce');
  assert.deepEqual(second.lintFindings, LINT_FINDINGS);
});

test('judge: lintFindings is [] for any other cause and for a verdict', async (t) => {
  const deps = await judgeEnv(t);
  const refused = prOf(1, { ready: false, outcome: 'refused', reason: 'secrets_scan:x', lintFindings: LINT_FINDINGS });
  const prFailed = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), pr: refused, gate: null, exam: null, sceptic: null, prev: null }, deps);
  assert.equal(prFailed.reason, 'pr_failed:secrets_scan:x');
  assert.deepEqual(prFailed.lintFindings, []);
  const verdict = await judgeWith({ issue: 929, rep: repOf(1), check: checkOf(1), exam: examOf(1), sceptic: scepticOf(1), prev: null }, deps);
  assert.equal(verdict.verdict, 'still_broken');
  assert.deepEqual(verdict.lintFindings, []);
});

test('reproducer: attempt 2 passes the judge\'s lintFindings to the prompt; attempt 1 and a non-array give []', async (t) => {
  const env = await setup(t, { reproducer: [{ kind: 'good' }, { kind: 'good' }] });
  const scout = await scoutStep({ issue: 929 }, env.deps);
  await reproducerStep({ issue: 929, scout, judge: null }, env.deps, {});
  assert.deepEqual(env.calls.buildReproducerPrompt[0].lintFindings, []);
  const judge = { attempt: 1, retry: true, final: false, reason: 'weak_test:fork_lint', lintFindings: LINT_FINDINGS };
  const rep = await reproducerStep({ issue: 929, scout, judge }, env.deps, {});
  assert.equal(rep.attempt, 2);
  assert.deepEqual(env.calls.buildReproducerPrompt[1].lintFindings, LINT_FINDINGS);
  assert.equal(env.calls.buildReproducerPrompt[1].retryReason, 'weak_test:fork_lint');
  assert.deepEqual(env.calls.buildReproducerPrompt[1].sonarFindings, []);
  const prompt = env.calls.runTirion[1].prompt;
  assert.ok(prompt.includes(describeRetryReason('weak_test:fork_lint')));
  assert.ok(prompt.includes("ESLint no-unused-vars (line 4): 'x' is assigned a value but never used."));

  const env2 = await setup(t, { reproducer: [{ kind: 'good' }, { kind: 'good' }] });
  const scout2 = await scoutStep({ issue: 929 }, env2.deps);
  await reproducerStep({ issue: 929, scout: scout2, judge: null }, env2.deps, {});
  await reproducerStep({ issue: 929, scout: scout2, judge: { ...judge, lintFindings: 'nope' } }, env2.deps, {});
  assert.deepEqual(env2.calls.buildReproducerPrompt[1].lintFindings, []);
});

// ---------------------------------------------------------------------------
// sonarGateStep
// ---------------------------------------------------------------------------

const readyPr = (extra = {}) => openedPrOf(1, extra);

test('sonar_gate: a skipped PR (gate off) is ok, skipped, and SonarQube is not asked', async (t) => {
  const env = await setup(t);
  const out = await sonarGateStep({ issue: 929, pr: prOf(1) }, env.deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.ok, true);
  assert.equal(out.outcome, 'skipped');
  assert.equal(out.reason, 'gate_off');
  assert.equal(env.count('sonarGate'), 0);
  plain(out);
});

test('sonar_gate: reads the verdict on the PR\'s exact head commit with the configured waits', async (t) => {
  const sleep = async () => {};
  const env = await gateEnv(t, {}, { gateTimeoutMs: 5000, gateIntervalMs: 100 }, { sleep });
  const out = await sonarGateStep({ issue: 929, pr: readyPr() }, env.deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.ok, true);
  assert.equal(out.outcome, 'passed');
  assert.equal(out.reason, 'ok');
  assert.equal(out.gateStatus, 'OK');
  assert.equal(out.analysedSha, HEAD_SHA);
  assert.equal(out.issueCount, 0);
  assert.deepEqual(out.rules, []);
  assert.deepEqual(out.findings, []);
  assert.equal(typeof out.summary, 'string');
  plain(out);
  const call = env.calls.sonarGate[0];
  assert.equal(call.projectKey, env.config.sonarProjectKey);
  assert.equal(call.pullRequest, 14);
  assert.equal(call.headSha, HEAD_SHA);
  assert.equal(call.token, 'sonar-token');
  assert.equal(call.fetch, env.config.fetch);
  assert.equal(call.now, env.deps.now);
  assert.equal(call.sleep, sleep);
  assert.equal(call.timeoutMs, 5000);
  assert.equal(call.intervalMs, 100);
});

test('sonar_gate: the default waits are the config defaults', async (t) => {
  const env = await gateEnv(t);
  await sonarGateStep({ issue: 929, pr: readyPr() }, env.deps);
  const call = env.calls.sonarGate[0];
  assert.equal(call.timeoutMs, 480000);
  assert.equal(call.intervalMs, 30000);
  assert.equal(call.sleep, undefined);
});

test('sonar_gate: new issues fail it; rules are distinct in order and findings are the first 10', async (t) => {
  const issues = Array.from({ length: 12 }, (_, i) => ({
    key: `K${i}`, rule: i % 3 === 0 ? 'javascript:S2699' : i % 3 === 1 ? 'javascript:S1481' : 'javascript:S2699', severity: 'MAJOR',
    file: FORK_PATH, line: i === 4 ? null : i + 1, message: `message ${i}`,
  }));
  const env = await gateEnv(t, { gate: [{ outcome: 'failed', issues }] });
  const out = await sonarGateStep({ issue: 929, pr: readyPr() }, env.deps);
  assert.equal(out.ok, false);
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'new_issues');
  assert.equal(out.gateStatus, 'OK');
  assert.equal(out.analysedSha, HEAD_SHA);
  assert.equal(out.issueCount, 12);
  assert.deepEqual(out.rules, ['javascript:S2699', 'javascript:S1481']);
  assert.equal(out.findings.length, 10);
  assert.deepEqual(out.findings[0], { rule: 'javascript:S2699', line: 1, message: 'message 0' });
  assert.deepEqual(out.findings[4], { rule: 'javascript:S1481', line: null, message: 'message 4' });
  assert.deepEqual(out.findings.at(-1), { rule: 'javascript:S2699', line: 10, message: 'message 9' });
  assert.deepEqual(Object.keys(out.findings[0]).sort(), ['line', 'message', 'rule']);
  plain(out);
});

test('sonar_gate: a gate that never answers is ok false, outcome timeout', async (t) => {
  const env = await gateEnv(t, { gate: [{ outcome: 'timeout' }] });
  const out = await sonarGateStep({ issue: 929, pr: readyPr() }, env.deps);
  assert.equal(out.ok, false);
  assert.equal(out.outcome, 'timeout');
  assert.equal(out.reason, 'gate_timeout');
  assert.equal(out.gateStatus, null);
  assert.equal(out.analysedSha, null);
  assert.deepEqual(out.findings, []);
});

test('sonar_gate: sonarGate errors pass through', async (t) => {
  const env = await gateEnv(t);
  env.tools.sonarGate = async () => { throw new Error('sonar_unauthorized:401'); };
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools, now: () => NOW });
  await assert.rejects(sonarGateStep({ issue: 929, pr: readyPr() }, deps), /sonar_unauthorized:401/);
});

test('sonar_gate: wiring bugs are TypeErrors', async (t) => {
  const env = await gateEnv(t);
  await assert.rejects(sonarGateStep({ issue: 0, pr: readyPr() }, env.deps), TypeError);
  await assert.rejects(sonarGateStep({ issue: 929, pr: null }, env.deps), TypeError);
  await assert.rejects(sonarGateStep({ issue: 929 }, env.deps), TypeError);
  await assert.rejects(sonarGateStep({ issue: 929, pr: readyPr({ attempt: 0 }) }, env.deps), TypeError);
  await assert.rejects(sonarGateStep({ issue: 929, pr: readyPr({ ready: false, outcome: 'refused' }) }, env.deps), TypeError);
  assert.equal(env.count('sonarGate'), 0);
});

// ---------------------------------------------------------------------------
// publishStep
// ---------------------------------------------------------------------------

const publishJudge = (verdict, extra = {}) => ({ attempt: 1, retry: false, final: true, verdict, reason: 'r', ...extra });
const PASSED = () => passedGateOf(1, { analysedSha: HEAD_SHA });

test('publish: gate off, judge not final, or no ready PR of the judge\'s attempt → none with the reason', async (t) => {
  const env = await setup(t);
  const off = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: prOf(1), gate: gateOf(1) }, env.deps);
  assert.deepEqual(off, { outcome: 'none', reason: 'gate_off', merge: null, coverage: null, summary: 'none gate_off' });
  plain(off);

  const on = await gateEnv(t);
  const retry = await publishStep({ issue: 929, judge: publishJudge(null, { retry: true, final: false }), pr: readyPr(), gate: PASSED() }, on.deps);
  assert.deepEqual(retry, { outcome: 'none', reason: 'not_final', merge: null, coverage: null, summary: 'none not_final' });

  for (const pr of [null, readyPr({ ready: false, outcome: 'refused' }), openedPrOf(2)]) {
    const out = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr, gate: PASSED() }, on.deps);
    assert.deepEqual(out, { outcome: 'none', reason: 'no_pr', merge: null, coverage: null, summary: 'none no_pr' });
  }
  for (const name of ['mergeRegressionPr', 'closePr', 'sonarCoverage']) assert.equal(on.count(name), 0, name);
});

const STALE = () => ({ outcome: 'closed', number: 12, branch: 'nightshift/night-2026-12-20/issue-929-test', summary: 'closed #12' });

test('publish: a final attempt without a ready PR closes the stale PR an earlier pass opened (contract example)', async (t) => {
  const lintFailed = readyPr({ attempt: 2, ready: false, outcome: 'lint_failed', number: null, url: null, headSha: null });
  for (const pr of [null, lintFailed, openedPrOf(1)]) {
    const env = await gateEnv(t, { closeStalePr: STALE });
    const judge = publishJudge('could_not_reproduce', { attempt: 2 });
    const out = await publishStep({ issue: 929, judge, pr, gate: null }, env.deps);
    assert.deepEqual(out, { outcome: 'closed', reason: 'stale_pr', merge: null, coverage: null, summary: 'closed #12 stale_pr' });
    plain(out);
    assert.equal(env.count('closeStalePr'), 1);
    const call = env.calls.closeStalePr[0];
    assert.equal(call.issue, 929);
    assert.equal(call.kind, 'test');
    assert.equal(call.nightId, NIGHT_ID);
    assert.equal(call.token, 'gh-token');
    assert.equal(call.fetch, env.config.fetch);
    assert.equal(call.forkRepo, env.config.forkRepo);
    for (const name of ['mergeRegressionPr', 'closePr', 'sonarCoverage']) assert.equal(env.count(name), 0, name);
  }
});

test('publish: no stale PR is looked for with the gate off, before the verdict is final, or with a ready PR', async (t) => {
  const off = await setup(t);
  await publishStep({ issue: 929, judge: publishJudge('still_broken'), pr: null, gate: null }, off.deps);
  assert.equal(off.count('closeStalePr'), 0);
  const on = await gateEnv(t);
  await publishStep({ issue: 929, judge: publishJudge(null, { retry: true, final: false }), pr: null, gate: null }, on.deps);
  for (const verdict of ['already_fixed', 'still_broken', 'could_not_reproduce']) {
    await publishStep({ issue: 929, judge: publishJudge(verdict), pr: readyPr(), gate: PASSED() }, on.deps);
  }
  assert.equal(on.count('closeStalePr'), 0);
});

test('publish: a closeStalePr error passes through', async (t) => {
  const env = await gateEnv(t, { closeStalePr: () => { throw new Error('github_http:502:pulls list'); } });
  await assert.rejects(
    publishStep({ issue: 929, judge: publishJudge('could_not_reproduce'), pr: null, gate: null }, env.deps),
    { message: 'github_http:502:pulls list' },
  );
});

test('publish: already_fixed with the gate passed merges the PR, then reads the coverage change', async (t) => {
  const sleep = async () => {};
  const env = await gateEnv(t, {}, { mergeTimeoutMs: 9000 }, { sleep });
  const out = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: readyPr(), gate: PASSED() }, env.deps);
  assert.deepEqual(out, {
    outcome: 'merged', reason: null, merge: { outcome: 'merged', reason: null }, coverage: { before: 99.1, after: 99.3, change: 0.2 },
    summary: 'merged #14',
  });
  plain(out);
  const merge = env.calls.mergeRegressionPr[0];
  assert.equal(merge.number, 14);
  assert.equal(merge.headSha, HEAD_SHA);
  assert.deepEqual(merge.gate, { outcome: 'passed', analysedSha: HEAD_SHA });
  assert.equal(merge.token, 'gh-token');
  assert.equal(merge.fetch, env.config.fetch);
  assert.equal(merge.forkRepo, env.config.forkRepo);
  assert.equal(merge.now, env.deps.now);
  assert.equal(merge.sleep, sleep);
  assert.equal(merge.timeoutMs, 9000);
  const coverage = env.calls.sonarCoverage[0];
  assert.equal(coverage.projectKey, env.config.sonarProjectKey);
  assert.equal(coverage.pullRequest, 14);
  assert.equal(coverage.token, 'sonar-token');
  assert.equal(coverage.fetch, env.config.fetch);
  assert.equal(env.count('closePr'), 0);
});

test('publish: a refused merge is outcome refused with its reason and no coverage is read', async (t) => {
  const env = await gateEnv(t, { merge: { outcome: 'refused', reason: 'ci_failed', number: 14, headSha: HEAD_SHA, ci: [], summary: 'refused #14 ci_failed' } });
  const out = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: readyPr(), gate: PASSED() }, env.deps);
  assert.deepEqual(out, {
    outcome: 'refused', reason: 'ci_failed', merge: { outcome: 'refused', reason: 'ci_failed' }, coverage: null, summary: 'refused #14 ci_failed',
  });
  assert.equal(env.count('sonarCoverage'), 0);
  assert.equal(env.count('closePr'), 0, 'a refused merge does not close the PR');
});

test('publish: coverage that is unavailable or fails to read is null; the merge still counts', async (t) => {
  const unavailable = await gateEnv(t, { coverage: { outcome: 'unavailable', before: null, after: null, change: null, reason: 'no_measure' } });
  const a = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: readyPr(), gate: PASSED() }, unavailable.deps);
  assert.equal(a.outcome, 'merged');
  assert.equal(a.coverage, null);
  const thrown = await gateEnv(t);
  thrown.tools.sonarCoverage = async () => { throw new Error('sonar_malformed:measures'); };
  const deps = createStepDeps({ config: thrown.rawConfig, tools: thrown.tools, now: () => NOW });
  const b = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: readyPr(), gate: PASSED() }, deps);
  assert.equal(b.outcome, 'merged');
  assert.equal(b.coverage, null);
  assert.deepEqual(b.merge, { outcome: 'merged', reason: null });
});

test('publish: a still_broken test stays open: left_open, nothing merged or closed', async (t) => {
  const env = await gateEnv(t);
  const out = await publishStep({ issue: 929, judge: publishJudge('still_broken'), pr: readyPr(), gate: PASSED() }, env.deps);
  assert.equal(out.outcome, 'left_open');
  assert.equal(out.merge, null);
  assert.equal(out.coverage, null);
  assert.equal(out.summary, 'left_open #14');
  for (const name of ['mergeRegressionPr', 'closePr', 'sonarCoverage']) assert.equal(env.count(name), 0, name);
});

for (const verdict of ['could_not_reproduce', 'duplicate']) {
  test(`publish: a ${verdict} verdict closes the PR`, async (t) => {
    const env = await gateEnv(t);
    const out = await publishStep({ issue: 929, judge: publishJudge(verdict), pr: readyPr(), gate: PASSED() }, env.deps);
    assert.equal(out.outcome, 'closed');
    assert.equal(out.merge, null);
    assert.equal(out.coverage, null);
    assert.equal(out.summary, 'closed #14');
    assert.equal(env.count('closePr'), 1);
    const call = env.calls.closePr[0];
    assert.equal(call.number, 14);
    assert.equal(call.token, 'gh-token');
    assert.equal(call.fetch, env.config.fetch);
    assert.equal(call.forkRepo, env.config.forkRepo);
    assert.equal(env.count('mergeRegressionPr'), 0);
  });
}

test('publish: already_fixed whose gate did not pass (failed, or another attempt\'s, or missing) is closed, never merged', async (t) => {
  for (const gate of [failedGateOf(1), passedGateOf(2, { analysedSha: HEAD_SHA }), null]) {
    const env = await gateEnv(t);
    const out = await publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: readyPr(), gate }, env.deps);
    assert.equal(out.outcome, 'closed', JSON.stringify(gate));
    assert.equal(env.count('mergeRegressionPr'), 0);
    assert.equal(env.count('closePr'), 1);
  }
});

test('publish: a PR that was already merged shows as merged when closing', async (t) => {
  const env = await gateEnv(t, { closePr: { outcome: 'merged', number: 14, summary: 'merged #14' } });
  const out = await publishStep({ issue: 929, judge: publishJudge('could_not_reproduce'), pr: readyPr(), gate: PASSED() }, env.deps);
  assert.equal(out.outcome, 'merged');
  assert.equal(out.summary, 'merged #14');
});

test('publish: tool errors pass through; a bad issue is a TypeError', async (t) => {
  const env = await gateEnv(t);
  env.tools.mergeRegressionPr = async () => { throw new Error('upstream_refused'); };
  const deps = createStepDeps({ config: env.rawConfig, tools: env.tools, now: () => NOW });
  await assert.rejects(publishStep({ issue: 929, judge: publishJudge('already_fixed'), pr: readyPr(), gate: PASSED() }, deps), /upstream_refused/);
  await assert.rejects(publishStep({ issue: 0, judge: publishJudge('already_fixed'), pr: readyPr(), gate: PASSED() }, env.deps), TypeError);
});
