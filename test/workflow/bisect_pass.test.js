// Black-box tests of src/workflow/bisect_pass.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { FileOmegaAuditLogStore, SqliteWorkflowRunStore, createOmega, createWorkflowCheckpointer } from '@future-agi/omega-core';
import {
  BISECT_STEP_IDS, BISECT_WORKFLOW_ID, MAX_BISECT_NIGHT_ID, REAL_BISECT_TOOLS,
  bisectClerkStep, bisectStep, buildBisectWorkflow, createBisectDeps, runBisects,
} from '../../src/workflow/bisect_pass.js';
import { reportData } from '../../src/report/report_data.js';
import { renderHtml, renderMarkdown } from '../../src/report/render.js';
import { AUDIT_FILE, takeLock } from '../../src/tools/audit_chain.js';
import { listRecords, readRecord, writeRecord } from '../../src/tools/ledger.js';
import { NIGHT_LOCK, STATE_DIR, stateFileFor } from '../../src/workflow/night.js';
import { NIGHT_ID as NIGHT, NOW, baseConfig, defer, tempRoot } from '../fixtures/workflow/fakes.js';
import { writeFiles } from '../fixtures/bisect/fakes.js';

const KEY = '0123456789abcdef-bisect-key';
const SHA = '1a2b3c4d5e'.repeat(4);
const OTHER_SHA = 'ff'.repeat(20);
const ledgerDirOf = (root, nightId = NIGHT) => path.join(root, 'runs', 'ledger', nightId);
const recordOf = (root, issue, nightId) => readRecord({ dir: ledgerDirOf(root, nightId), issue });

const found = (commit = SHA) => ({ outcome: 'found', commit, reason: null, tested: 7, summary: `found ${commit.slice(0, 10)} (7 commits tested)` });
const versionLevel = (reason) => ({ outcome: 'version_level', commit: null, reason, tested: 3, summary: `version_level ${reason}` });
const fixSearch = (lastBad = '1.10.4', firstGood = '1.10.5') => ({ kind: 'fix_search', attempt: 1, outcome: 'found', lastBad, firstGood, probes: [] });
const LEVEL_BEFORE = { kind: 'level', level: 'version', note: 'version level: npm run bisect has not looked for the fixing commit yet' };

/** Writes an already-fixed record as the night leaves it, and its proof. */
async function seed(root, issue, extra = {}, { nightId = NIGHT, proof = true, now = NOW } = {}) {
  const proofFile = `runs/proofs/${nightId}/${issue}.test.cjs`;
  if (proof) writeFiles(root, { [proofFile]: `// proof ${issue}\n` });
  return writeRecord({
    dir: ledgerDirOf(root, nightId),
    now: () => now,
    record: {
      issue, title: `Bug ${issue}`, verdict: 'already_fixed', reason: 'fixed_by_version', proofFile, tz: 'America/New_York', nightId,
      versions: { reported: '1.9.7', latest: '1.11.13', fix: '1.10.5' }, runs: [{ kind: 'attempt', attempt: 1 }, fixSearch(), LEVEL_BEFORE], ...extra,
    },
  });
}

/**
 * Fake worktree and bisect tools over the real ledger. scenario: prepare, reset (results), removed by default;
 * bisect: { [issue]: result | Error | Array of them, one per call } (default found SHA).
 */
function makeTools(scenario = {}) {
  const calls = [];
  const note = (name, input) => calls.push({ name, input });
  const tools = {
    prepareWorktree: async (input) => {
      note('prepareWorktree', input);
      return { outcome: 'created', dir: path.join(input.workRoot, `issue-${input.issue}`), ref: 'dev', ...scenario.prepare };
    },
    resetWorktree: async (input) => { note('resetWorktree', input); return { outcome: 'clean', dir: input.dir, ...scenario.reset }; },
    removeWorktree: async (input) => { note('removeWorktree', input); return { outcome: 'removed', dir: input.dir }; },
    bisectCommit: async (input) => {
      note('bisectCommit', input);
      const entry = scenario.bisect?.[input.issue] ?? found();
      const answer = Array.isArray(entry) ? entry.shift() : entry;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const of = (name) => calls.filter((c) => c.name === name).map((c) => c.input);
  return { tools, calls, of };
}

const run = async () => ({ code: 0, stdout: '', stderr: '' });

async function setup(t, scenario = {}) {
  const root = await tempRoot(t, 'still broken bisect pass ');
  const fake = makeTools(scenario);
  const deps = createBisectDeps({ config: baseConfig(root), tools: fake.tools, now: () => NOW, run });
  return { root, deps, ...fake };
}

// ---------------------------------------------------------------------------
// constants, createBisectDeps, buildBisectWorkflow
// ---------------------------------------------------------------------------

test('constants', () => {
  assert.equal(BISECT_WORKFLOW_ID, 'nightshift-bisect');
  assert.deepEqual([...BISECT_STEP_IDS], ['bisect', 'bisect_clerk']);
  assert.equal(MAX_BISECT_NIGHT_ID, 57);
  assert.ok(Object.isFrozen(BISECT_STEP_IDS) && Object.isFrozen(REAL_BISECT_TOOLS));
  for (const [name, fn] of Object.entries(REAL_BISECT_TOOLS)) assert.equal(typeof fn, 'function', name);
});

const ROOT = path.resolve('bisect-test-root');

test('createBisectDeps: replacements are kept, the rest is real, the config is filled in', () => {
  const bisectCommit = async () => found();
  const now = () => 7;
  const deps = createBisectDeps({ config: baseConfig(ROOT), tools: { bisectCommit }, now, run });
  assert.equal(deps.tools.bisectCommit, bisectCommit);
  assert.equal(deps.tools.prepareWorktree, REAL_BISECT_TOOLS.prepareWorktree);
  assert.equal(deps.now, now);
  assert.equal(deps.run, run);
  assert.equal(deps.config.ledgerDir, ledgerDirOf(ROOT));
  const plain = createBisectDeps({ config: baseConfig(ROOT) });
  assert.equal(typeof plain.run, 'function');
  assert.equal(plain.now, Date.now);
});

const BAD_DEPS = [
  ['no config', {}],
  ['a relative root', { config: baseConfig('relative') }],
  ['an invalid nightId', { config: baseConfig(ROOT, { nightId: 'a/b' }) }],
  ['tools not an object', { config: baseConfig(ROOT), tools: 5 }],
  ['a tool that is not a function', { config: baseConfig(ROOT), tools: { bisectCommit: 'x' } }],
  ['now not a function', { config: baseConfig(ROOT), now: 5 }],
  ['run not a function', { config: baseConfig(ROOT), run: 'git' }],
];
for (const [name, deps] of BAD_DEPS) {
  test(`createBisectDeps and buildBisectWorkflow: ${name} is a TypeError`, () => {
    assert.throws(() => createBisectDeps(deps), TypeError);
    assert.throws(() => buildBisectWorkflow(deps), TypeError);
  });
}

test('createBisectDeps: a nightId of 57 characters is the longest', () => {
  assert.equal(createBisectDeps({ config: baseConfig(ROOT, { nightId: 'n'.repeat(57) }) }).config.nightId.length, 57);
  assert.throws(
    () => createBisectDeps({ config: baseConfig(ROOT, { nightId: 'n'.repeat(58) }) }),
    { name: 'TypeError', message: 'nightId must be at most 57 characters' },
  );
});

test('buildBisectWorkflow: the workflow has the bisect id', () => {
  assert.equal(buildBisectWorkflow({ config: baseConfig(ROOT) }).workflow.id, BISECT_WORKFLOW_ID);
});

// ---------------------------------------------------------------------------
// bisectStep
// ---------------------------------------------------------------------------

test('bisectStep: bisects the last fix search of the record in its own worktree, then removes it', async (t) => {
  const env = await setup(t);
  await seed(env.root, 1272, { runs: [fixSearch('1.0.0', '1.0.1'), fixSearch('1.10.4', '1.10.5')] });
  assert.deepEqual(await bisectStep({ issue: 1272 }, env.deps), {
    outcome: 'found', commit: SHA, reason: null, summary: 'found 1a2b3c4d5e (7 commits tested)',
  });
  const dir = path.join(env.root, 'work dir', 'bisect', 'issue-1272');
  const [prepared] = env.of('prepareWorktree');
  assert.equal(prepared.issue, 1272);
  assert.equal(prepared.workRoot, path.join(env.root, 'work dir', 'bisect'));
  assert.equal(prepared.forkDir, env.deps.config.forkDir);
  const [input] = env.of('bisectCommit');
  assert.equal(input.issue, 1272);
  assert.equal(input.worktree, dir);
  assert.equal(input.forkDir, env.deps.config.forkDir);
  assert.equal(input.cacheDir, env.deps.config.cacheDir);
  assert.equal(input.proofFile, path.join(env.root, 'runs', 'proofs', NIGHT, '1272.test.cjs'));
  assert.equal(input.tz, 'America/New_York');
  assert.deepEqual([input.lastBad, input.firstGood], ['1.10.4', '1.10.5']);
  assert.equal(env.of('removeWorktree')[0].dir, dir);
  assert.equal(env.calls.at(-1).name, 'removeWorktree');
});

test('bisectStep: a record without a zone is bisected in UTC', async (t) => {
  const env = await setup(t);
  await seed(env.root, 1, { tz: null });
  await bisectStep({ issue: 1 }, env.deps);
  assert.equal(env.of('bisectCommit')[0].tz, 'UTC');
});

test('bisectStep: bisectCommit\'s version-level reason and summary pass through; the worktree is removed', async (t) => {
  const env = await setup(t, { bisect: { 1: versionLevel('ends_differ:v1.10.4 fixed') } });
  await seed(env.root, 1);
  assert.deepEqual(await bisectStep({ issue: 1 }, env.deps), {
    outcome: 'version_level', commit: null, reason: 'ends_differ:v1.10.4 fixed', summary: 'version_level ends_differ:v1.10.4 fixed',
  });
  assert.equal(env.of('removeWorktree').length, 1);
});

test('bisectStep: no record, or another verdict, is not_checked; no worktree is made', async (t) => {
  const env = await setup(t);
  await seed(env.root, 2, { verdict: 'still_broken' });
  await seed(env.root, 3, { verdict: null });
  for (const issue of [1, 2, 3]) {
    assert.deepEqual(await bisectStep({ issue }, env.deps), { outcome: 'not_checked', commit: null, reason: 'not_fixed', summary: 'not_checked not_fixed' });
  }
  assert.deepEqual(env.calls, []);
});

for (const [name, extra, options, reason] of [
  ['no fix search', { runs: [{ kind: 'attempt', attempt: 1 }] }, {}, 'no_range'],
  ['no proofFile', { proofFile: null }, {}, 'no_proof'],
  ['a missing proof file', {}, { proof: false }, 'no_proof'],
]) {
  test(`bisectStep: ${name} is version_level ${reason}`, async (t) => {
    const env = await setup(t);
    await seed(env.root, 1, extra, options);
    assert.deepEqual(await bisectStep({ issue: 1 }, env.deps), { outcome: 'version_level', commit: null, reason, summary: `version_level ${reason}` });
    assert.equal(env.of('bisectCommit').length, 0);
  });
}

test('bisectStep: a worktree that cannot be prepared or reset is version_level with the step or reason', async (t) => {
  const failed = await setup(t, { prepare: { outcome: 'failed', reason: 'git_failed', step: 'add', code: 128, stderr: 'x' } });
  await seed(failed.root, 1);
  assert.deepEqual(await bisectStep({ issue: 1 }, failed.deps), { outcome: 'version_level', commit: null, reason: 'worktree:add', summary: 'version_level worktree:add' });
  const dirty = await setup(t, { prepare: { outcome: 'reused' }, reset: { outcome: 'dirty', reason: 'changes_left', changes: ['?? x'] } });
  await seed(dirty.root, 1);
  assert.equal((await bisectStep({ issue: 1 }, dirty.deps)).reason, 'worktree:changes_left');
  assert.equal(failed.of('bisectCommit').length + dirty.of('bisectCommit').length, 0);
});

test('bisectStep: a reused worktree is reset before the bisect', async (t) => {
  const env = await setup(t, { prepare: { outcome: 'reused' } });
  await seed(env.root, 1);
  assert.equal((await bisectStep({ issue: 1 }, env.deps)).outcome, 'found');
  assert.deepEqual(env.calls.map((c) => c.name), ['prepareWorktree', 'resetWorktree', 'bisectCommit', 'removeWorktree']);
});

test('bisectStep: an error of the bisect passes through, and the worktree is removed first', async (t) => {
  const env = await setup(t, { bisect: { 1: new Error('git_failed:start:boom') } });
  await seed(env.root, 1);
  await assert.rejects(bisectStep({ issue: 1 }, env.deps), { message: 'git_failed:start:boom' });
  assert.equal(env.calls.at(-1).name, 'removeWorktree');
});

// ---------------------------------------------------------------------------
// bisectClerkStep
// ---------------------------------------------------------------------------

const levelsOf = (record) => record.runs.filter((r) => r.kind === 'level');

test('bisectClerkStep found: the commit, one commit-level run, every other field kept', async (t) => {
  const env = await setup(t);
  const before = await seed(env.root, 1272, { runs: [{ kind: 'attempt', attempt: 1 }, fixSearch(), LEVEL_BEFORE, LEVEL_BEFORE] });
  const out = await bisectClerkStep({ issue: 1272, bisect: found() }, env.deps);
  assert.deepEqual(out, { outcome: 'recorded', commit: SHA, sameFixAs: null, summary: `recorded ${SHA}` });
  const after = await recordOf(env.root, 1272);
  assert.deepEqual(levelsOf(after), [{ kind: 'level', level: 'commit', note: `commit level: fixed by ${SHA}` }]);
  assert.deepEqual(after.runs.filter((r) => r.kind !== 'level'), [{ kind: 'attempt', attempt: 1 }, fixSearch()]);
  assert.deepEqual({ ...after, runs: null, updatedAt: null }, { ...before, commit: SHA, runs: null, updatedAt: null });
});

test('bisectClerkStep: the newer of two issues with one commit names the older; both stay already_fixed', async (t) => {
  const env = await setup(t);
  await seed(env.root, 1272);
  await seed(env.root, 1300);
  await bisectClerkStep({ issue: 1272, bisect: found() }, env.deps);
  assert.deepEqual(await bisectClerkStep({ issue: 1300, bisect: found() }, env.deps), {
    outcome: 'recorded', commit: SHA, sameFixAs: 1272, summary: `recorded ${SHA}, same fix as #1272`,
  });
  assert.equal((await bisectClerkStep({ issue: 1272, bisect: found() }, env.deps)).sameFixAs, null, 'the older one names nobody');
  const records = await listRecords({ dir: ledgerDirOf(env.root) });
  assert.deepEqual(records.map((r) => [r.issue, r.verdict, r.commit, r.sameFixAs, r.duplicateOf]), [
    [1272, 'already_fixed', SHA, null, null], [1300, 'already_fixed', SHA, 1272, null],
  ]);
});

test('bisectClerkStep: the older issue may be from any night; the lowest one is named', async (t) => {
  const env = await setup(t);
  await seed(env.root, 900, { commit: SHA }, { nightId: 'night-2026-12-18', now: NOW - 1000 });
  await seed(env.root, 1272, { commit: SHA }, { nightId: 'night-2026-12-25', now: NOW + 1000 });
  await seed(env.root, 1300);
  assert.equal((await bisectClerkStep({ issue: 1300, bisect: found() }, env.deps)).sameFixAs, 900);
  assert.equal((await recordOf(env.root, 1300)).verdict, 'already_fixed');
  assert.equal((await recordOf(env.root, 900, 'night-2026-12-18')).sameFixAs, null);
});

test('bisectClerkStep: another commit, another verdict, a higher issue and an older night\'s own record are not the same fix', async (t) => {
  const env = await setup(t);
  await seed(env.root, 10, { commit: OTHER_SHA });
  await seed(env.root, 11, { commit: SHA, verdict: 'still_broken' });
  await seed(env.root, 12);
  await seed(env.root, 1400, { commit: SHA });
  await seed(env.root, 1300, { commit: SHA }, { nightId: 'night-2026-12-18' });
  await seed(env.root, 1300);
  assert.equal((await bisectClerkStep({ issue: 1300, bisect: found() }, env.deps)).sameFixAs, null);
});

test('bisectClerkStep version_level: no commit, no same fix, one run with the reason', async (t) => {
  const env = await setup(t);
  await seed(env.root, 1300, { commit: SHA, sameFixAs: 1272 });
  assert.deepEqual(await bisectClerkStep({ issue: 1300, bisect: versionLevel('step_cap') }, env.deps), {
    outcome: 'recorded', commit: null, sameFixAs: null, summary: 'recorded version level: step_cap',
  });
  const record = await recordOf(env.root, 1300);
  assert.deepEqual([record.commit, record.sameFixAs], [null, null]);
  assert.deepEqual(levelsOf(record), [{ kind: 'level', level: 'version', note: 'version level: step_cap' }]);
});

test('bisectClerkStep not_checked: nothing is written', async (t) => {
  const env = await setup(t);
  await seed(env.root, 1);
  const file = path.join(ledgerDirOf(env.root), '1.json');
  const before = await readFile(file, 'utf8');
  const bisect = { outcome: 'not_checked', commit: null, reason: 'not_fixed', summary: 'not_checked not_fixed' };
  assert.deepEqual(await bisectClerkStep({ issue: 1, bisect }, env.deps), { outcome: 'not_checked', commit: null, sameFixAs: null, summary: 'not_checked' });
  assert.equal(await readFile(file, 'utf8'), before);
  await bisectClerkStep({ issue: 2, bisect }, env.deps);
  assert.equal(await recordOf(env.root, 2), null);
});

for (const verdict of ['already_fixed', 'still_broken', 'duplicate', 'could_not_reproduce', null]) {
  test(`bisectClerkStep: the verdict ${verdict} never changes, whatever the bisect says`, async (t) => {
    const env = await setup(t);
    await seed(env.root, 5, { commit: SHA });
    const extra = { verdict, reason: 'as it was', duplicateOf: verdict === 'duplicate' ? 5 : null };
    await seed(env.root, 9, extra);
    for (const bisect of [found(), versionLevel('time_cap'), { outcome: 'not_checked', commit: null, reason: 'not_fixed', summary: 'x' }]) {
      await bisectClerkStep({ issue: 9, bisect }, env.deps);
      const record = await recordOf(env.root, 9);
      assert.deepEqual({ verdict: record.verdict, reason: record.reason, duplicateOf: record.duplicateOf }, extra, bisect.outcome);
    }
  });
}

test('both steps: a bad issue, and a clerk without a bisect, are TypeErrors', async (t) => {
  const env = await setup(t);
  for (const issue of [0, -1, 1.5, '1', undefined]) {
    await assert.rejects(async () => bisectStep({ issue }, env.deps), TypeError, String(issue));
    await assert.rejects(async () => bisectClerkStep({ issue, bisect: found() }, env.deps), TypeError, String(issue));
  }
  for (const bisect of [null, undefined]) await assert.rejects(async () => bisectClerkStep({ issue: 1, bisect }, env.deps), TypeError);
});

// ---------------------------------------------------------------------------
// runBisects (the real Omega with a temp-file store; fake tools)
// ---------------------------------------------------------------------------

async function pass(root, scenario = {}, { input = {}, deps = {} } = {}) {
  const fake = makeTools(scenario);
  const prints = [];
  const nightId = input.nightId ?? NIGHT;
  let t = NOW;
  const result = await runBisects({
    nightId, config: baseConfig(root, { nightId }), auditKey: KEY, now: () => (t += 1000), print: (line) => prints.push(line),
    deps: { tools: fake.tools, run, ...deps }, ...input,
  });
  const logFile = path.join(root, 'runs', `${nightId}-bisect.log`);
  const lines = existsSync(logFile) ? (await readFile(logFile, 'utf8')).split('\n').filter(Boolean).map((l) => l.split('  ')) : [];
  return { result, prints, lines, logFile, ...fake };
}
const newRoot = (t) => tempRoot(t, 'still broken bisect run ');

test('runBisects: two issues with one fixing commit stay already_fixed, and the report says so', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1300);
  await seed(root, 1272);
  const p = await pass(root);
  assert.deepEqual(p.result, { exitCode: 0, reason: 'done', issues: [1272, 1300], commits: { 1272: SHA, 1300: SHA } });
  assert.deepEqual(p.of('bisectCommit').map((i) => i.issue), [1272, 1300]);
  assert.equal(p.prints.at(-1), `bisect ${NIGHT} stopped (done): 2 of 2 fixed issues name their commit`);

  const records = await listRecords({ dir: ledgerDirOf(root) });
  assert.deepEqual(records.map((r) => [r.issue, r.verdict, r.sameFixAs]), [[1272, 'already_fixed', null], [1300, 'already_fixed', 1272]]);
  const logText = [1272, 1300].map((n) => `2026-12-20T01:02:03.000Z  #${n}  clerk  recorded already_fixed fixed_by_version  $0.0000`).join('\n');
  const data = reportData({ nightId: NIGHT, logText, records });
  assert.equal(data.verdictCounts.already_fixed, 2);
  assert.equal(data.verdictCounts.duplicate, 0);
  assert.deepEqual(data.honesty.notRun, []);
  for (const out of [renderMarkdown({ data }), renderHtml({ data })]) {
    assert.ok(out.includes('Close these 2 issues now'));
    assert.equal(out.split(', same fix as').length, 2, 'only the newer one names the older');
    assert.ok(out.includes(`https://github.com/iamkun/dayjs/commit/${SHA}`));
  }
});

test('runBisects: the older issue\'s record may be from another night, and is not touched', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1272, { commit: SHA }, { nightId: 'night-2026-12-18', now: NOW - 1000 });
  await seed(root, 1300);
  const older = await recordOf(root, 1272, 'night-2026-12-18');
  const p = await pass(root);
  assert.deepEqual(p.result.issues, [1300]);
  assert.deepEqual(p.result.commits, { 1300: SHA }, 'only this night\'s records');
  const newer = await recordOf(root, 1300);
  assert.deepEqual([newer.verdict, newer.sameFixAs], ['already_fixed', 1272]);
  assert.deepEqual(await recordOf(root, 1272, 'night-2026-12-18'), older);
});

test('runBisects: only already_fixed records without a commit are bisected; the named ones still count', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1, { commit: OTHER_SHA });
  await seed(root, 2, { verdict: 'still_broken' });
  await seed(root, 3, { verdict: 'duplicate', duplicateOf: 2 });
  await seed(root, 4);
  await seed(root, 5);
  const p = await pass(root, { bisect: { 4: versionLevel('time_cap') } });
  assert.deepEqual(p.result, { exitCode: 0, reason: 'done', issues: [4, 5], commits: { 1: OTHER_SHA, 5: SHA } });
  assert.equal(p.prints.at(-1), `bisect ${NIGHT} stopped (done): 2 of 3 fixed issues name their commit`);
  assert.deepEqual(levelsOf(await recordOf(root, 4)).map((r) => r.note), ['version level: time_cap']);
});

test('runBisects: its own log, chain and state; one line per step; threads are bisect-<n>', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1300);
  await seed(root, 1272);
  const p = await pass(root);
  const start = p.lines.find((l) => l[2] === 'bisect_start');
  assert.deepEqual([start[1], start[3]], ['-', 'issues 1272,1300']);
  for (const [step, results] of [
    ['bisect', ['found 1a2b3c4d5e (7 commits tested)', 'found 1a2b3c4d5e (7 commits tested)']],
    ['bisect_clerk', [`recorded ${SHA}`, `recorded ${SHA}, same fix as #1272`]],
  ]) {
    const lines = p.lines.filter((l) => l[2] === step);
    assert.deepEqual(lines.map((l) => l[1]), ['#1272', '#1300']);
    lines.forEach((l, i) => assert.ok(l[3].includes(results[i]), l.join('  ')));
  }
  assert.ok(p.lines.every((l) => l.at(-1) === '$0.0000'), 'no model, no cost');
  const audit = new FileOmegaAuditLogStore(path.join(root, 'runs', 'audit', `${NIGHT}-bisect`, AUDIT_FILE), Buffer.from(KEY, 'utf8'));
  assert.deepEqual(await audit.verifyChain(), { ok: true, length: p.lines.length });
  assert.equal(existsSync(path.join(root, NIGHT_LOCK)), false, 'the night lock is released');

  const store = await SqliteWorkflowRunStore.open(stateFileFor(root, `${NIGHT}-bisect`));
  defer(t, () => store.close());
  const checkpointer = createWorkflowCheckpointer({ store, durability: 'sync' });
  for (const n of [1272, 1300]) assert.equal((await createOmega({ journal: false }).getWorkflowState(`bisect-${n}`, { checkpointer })).status, 'succeeded');
});

test('runBisects: a bisect that throws once is tried again, with a fresh worktree', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1);
  const p = await pass(root, { bisect: { 1: [new Error('git_failed:start:locked'), found()] } });
  assert.equal(p.result.exitCode, 0);
  assert.deepEqual(p.result.commits, { 1: SHA });
  assert.equal(p.of('bisectCommit').length, 2);
  assert.equal(p.of('removeWorktree').length, 2);
});

test('runBisects: after two failures the issue fails (exit 1), its record stays as it was, and the next one runs', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1);
  await seed(root, 2);
  const before = await recordOf(root, 1);
  const p = await pass(root, { bisect: { 1: new Error('git_failed:start:locked') } });
  assert.equal(p.result.exitCode, 1);
  assert.equal(p.result.reason, 'done');
  assert.deepEqual(p.result.commits, { 2: SHA });
  assert.deepEqual(p.of('bisectCommit').map((i) => i.issue), [1, 1, 2]);
  assert.deepEqual(await recordOf(root, 1), before);
});

test('runBisects: a second pass runs nothing again, version-level issues included', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1);
  await seed(root, 2);
  const scenario = { bisect: { 1: versionLevel('untestable_commits') } };
  await pass(root, scenario);
  const again = await pass(root, scenario);
  assert.equal(again.result.exitCode, 0);
  assert.deepEqual(again.result.issues, [1]);
  assert.deepEqual(again.result.commits, { 2: SHA });
  assert.deepEqual(again.calls, []);
});

test('runBisects: nothing to bisect is a clean pass', async (t) => {
  const root = await newRoot(t);
  await seed(root, 2, { verdict: 'still_broken' });
  const p = await pass(root);
  assert.deepEqual(p.result, { exitCode: 0, reason: 'done', issues: [], commits: {} });
  assert.equal(p.lines.find((l) => l[2] === 'bisect_start')[3], 'issues none');
  assert.equal(p.prints.at(-1), `bisect ${NIGHT} stopped (done): 0 of 0 fixed issues name their commit`);
});

test('runBisects: with the night lock held nothing runs, exit 2', async (t) => {
  const root = await newRoot(t);
  await seed(root, 1);
  await seed(root, 2, { commit: SHA });
  await mkdir(path.join(root, STATE_DIR), { recursive: true });
  const held = await takeLock({ lock: path.join(root, NIGHT_LOCK) });
  defer(t, () => held.release());
  const p = await pass(root);
  assert.equal(p.result.exitCode, 2);
  assert.equal(p.result.reason, 'night_already_running');
  assert.deepEqual(p.result.commits, {});
  assert.deepEqual(p.calls, []);
  assert.equal(existsSync(p.logFile), false);
});

test('runBisects: a nightId of 57 characters works; a longer one and other bad input are TypeErrors', async (t) => {
  const root = await newRoot(t);
  const longest = await pass(root, {}, { input: { nightId: 'n'.repeat(57) } });
  assert.equal(longest.result.reason, 'done');
  for (const input of [{ nightId: 'n'.repeat(58) }, { nightId: 'a/b' }, { config: undefined }, { config: baseConfig('relative') }]) {
    await assert.rejects(async () => pass(root, {}, { input }), TypeError, JSON.stringify(input.nightId ?? 'config'));
  }
  await assert.rejects(async () => pass(root, {}, { deps: { tools: { bisectCommit: 5 } } }), TypeError);
});
