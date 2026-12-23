// Black-box tests of runMorningPass's retry rule (src/workflow/morning_pass.js), written from its JSDoc contract only
// (tests by subagent). The real Omega engine, run store, audit chain and lock in a temp folder; the workflow is the fix
// workflow over fakes (fixtures/fix/fakes.js), whose thread fails when the fake Tirion throws. A createOmega wrapper records
// every runWorkflow call (thread and input).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SqliteWorkflowRunStore, createOmega } from '@future-agi/omega-core';
import { MAX_PASS_RETRIES, runMorningPass } from '../../src/workflow/morning_pass.js';
import { buildFixWorkflow } from '../../src/workflow/fix_workflow.js';
import { stateFileFor } from '../../src/workflow/night.js';
import { KEY, NIGHT, fixConfig, makeClock, makeFixTools, makeRun, seedIssue, tempRoot } from '../fixtures/fix/fakes.js';
import { linesOf, resultOf, stepOf, verifyPass } from '../fixtures/duplicates/fakes.js';

const CRASH_CHILD = fileURLToPath(new URL('../fixtures/fix/retry_crash_child.js', import.meta.url));
const ID = `${NIGHT}-fix`;
const item = (issue) => ({ threadId: `fix-${issue}`, issue, input: { issue } });
const ONE = [item(929)];

/** createOmega whose runWorkflow calls are recorded as { threadId, input }. */
const recordingOmega = (runs) => (...args) => {
  const app = createOmega(...args);
  return new Proxy(app, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'runWorkflow') {
        return (workflow, input, options) => {
          runs.push({ threadId: options.threadId, input: structuredClone(input) });
          return target.runWorkflow(workflow, input, options);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

async function setup(t, issues = [929]) {
  const root = await tempRoot(t, 'still broken retry ');
  for (const issue of issues) await seedIssue(root, issue);
  return root;
}

/**
 * One fix pass over fakes. tirion: the fake Tirion's queue (the last repeats); fail: true is [{ kind: 'throw' }].
 * The rest overrides runMorningPass's input.
 */
async function pass(root, { fail = false, tirion = [fail ? { kind: 'throw' } : { kind: 'ok' }], items = ONE, ...input } = {}) {
  const fake = makeFixTools({ tirion });
  const git = makeRun();
  const clock = makeClock();
  const runs = [];
  const workflow = buildFixWorkflow({ config: fixConfig(root), tools: fake.tools, run: git.run, now: clock.now, sleep: clock.sleep });
  const result = await runMorningPass({
    nightId: NIGHT, pass: 'fix', root, auditKey: KEY, items, workflow, startLine: `issues ${items.map((i) => i.issue).join(', ')}`,
    budgetUsd: 5, now: clock.now, print: () => {}, deps: { createOmega: recordingOmega(runs) }, ...input,
  });
  return { result, fake, runs };
}

const lines = (root) => linesOf(root, ID);
const retryLines = (root) => lines(root).filter((l) => stepOf(l) === 'fix_retry');
const statuses = (result) => result.results.map((r) => [r.threadId, r.issue, r.status]);
/** The step names logged by the last pass: from its fix_start line on. */
const lastPassSteps = (root) => {
  const all = lines(root).map(stepOf);
  return all.slice(all.lastIndexOf('fix_start'));
};

async function threadRecords(root, threadId) {
  const store = await SqliteWorkflowRunStore.open(stateFileFor(root, ID));
  try {
    return await store.listByThread(threadId);
  } finally {
    store.close();
  }
}

/** A finished first pass whose thread fix-929 failed. */
async function failedFirst(t, issues) {
  const root = await setup(t, issues);
  const first = await pass(root, { fail: true });
  assert.deepEqual(statuses(first.result), [['fix-929', 929, 'failed']], 'the fixture: the first thread fails');
  return root;
}

test('MAX_PASS_RETRIES is 9', () => {
  assert.equal(MAX_PASS_RETRIES, 9);
});

test('without retryFailed a failed thread keeps its status: nothing new is started or logged for it', async (t) => {
  const root = await failedFirst(t);
  for (const retryFailed of [undefined, false]) {
    const before = lines(root).length;
    const { result, fake, runs } = await pass(root, retryFailed === undefined ? {} : { retryFailed });
    assert.deepEqual(statuses(result), [['fix-929', 929, 'failed']], String(retryFailed));
    assert.equal(result.exitCode, 1);
    assert.deepEqual(runs, [], 'no thread is run');
    assert.equal(fake.count('runTirion'), 0);
    assert.deepEqual(lines(root).slice(before).map(stepOf), ['fix_start', 'fix_stop']);
  }
  assert.deepEqual(retryLines(root), []);
});

test('with retryFailed a failed thread runs again on <threadId>-retry-1 with input { ...item.input, retry: 1 }', async (t) => {
  const root = await failedFirst(t);
  const { result, fake, runs } = await pass(root, { retryFailed: true });
  assert.deepEqual(runs, [{ threadId: 'fix-929-retry-1', input: { issue: 929, retry: 1 } }]);
  assert.deepEqual(result.results, [{ threadId: 'fix-929-retry-1', issue: 929, status: 'succeeded' }]);
  assert.equal(result.exitCode, 0, 'exitCode follows the retried result');
  assert.equal(result.reason, 'done');
  assert.equal(fake.count('runTirion'), 1);
  assert.equal(fake.calls.runTirion[0].nightId, `${NIGHT}-r1`, 'the retry thread gets a fresh Tirion session');

  const [line, ...more] = retryLines(root);
  assert.equal(more.length, 0);
  assert.equal(line.split('  ')[1], '#929');
  assert.equal(resultOf(line), 'fix-929 failed; retrying on fix-929-retry-1');
  const steps = lastPassSteps(root);
  assert.deepEqual(steps.slice(0, 3), ['fix_start', 'fix_retry', 'fixer'], 'logged just before the retry thread runs');
  assert.deepEqual(steps.slice(-2), ['fix_end', 'fix_stop']);
  assert.equal((await verifyPass(root, ID)).exitCode, 0, 'the log and the chain still match');
});

test('the retry line comes after skip is asked; skip returning null lets the retry run', async (t) => {
  const root = await failedFirst(t);
  const seen = [];
  const { result } = await pass(root, {
    retryFailed: true,
    skip: (i) => {
      seen.push({ issue: i.issue, retryLines: retryLines(root).length });
      return null;
    },
  });
  assert.deepEqual(seen, [{ issue: 929, retryLines: 0 }], 'skip was asked before fix_retry was logged');
  assert.equal(retryLines(root).length, 1);
  assert.deepEqual(statuses(result), [['fix-929-retry-1', 929, 'succeeded']]);
});

test('an item that skip leaves out is not retried', async (t) => {
  const root = await failedFirst(t);
  const { result, fake, runs } = await pass(root, { retryFailed: true, skip: () => 'a human looks first' });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].issue, 929);
  assert.equal(result.results[0].status, 'skipped');
  assert.equal(result.exitCode, 0, 'a skip is no failure');
  assert.deepEqual(runs, []);
  assert.equal(fake.count('runTirion'), 0);
  assert.deepEqual(retryLines(root), []);
  const skips = lines(root).filter((l) => stepOf(l) === 'fix_skip');
  assert.equal(skips.length, 1);
  assert.equal(resultOf(skips[0]), 'a human looks first');
});

test('a rerun after the retry succeeded runs nothing and reports the retry thread, with or without retryFailed', async (t) => {
  const root = await failedFirst(t);
  await pass(root, { retryFailed: true });
  for (const retryFailed of [true, false]) {
    const before = lines(root).length;
    const { result, fake, runs } = await pass(root, { retryFailed });
    assert.deepEqual(result.results, [{ threadId: 'fix-929-retry-1', issue: 929, status: 'succeeded' }], String(retryFailed));
    assert.equal(result.exitCode, 0);
    assert.deepEqual(runs, []);
    assert.equal(fake.count('runTirion'), 0);
    assert.deepEqual(lines(root).slice(before).map(stepOf), ['fix_start', 'fix_stop']);
  }
  assert.equal(retryLines(root).length, 1);
});

test('a failed retry gets the next number: <threadId>-retry-2 with retry: 2', async (t) => {
  const root = await failedFirst(t);
  const second = await pass(root, { retryFailed: true, fail: true });
  assert.deepEqual(second.result.results, [{ threadId: 'fix-929-retry-1', issue: 929, status: 'failed' }]);
  assert.equal(second.result.exitCode, 1, 'exitCode follows the retried result');

  const third = await pass(root, { retryFailed: true });
  assert.deepEqual(third.runs, [{ threadId: 'fix-929-retry-2', input: { issue: 929, retry: 2 } }]);
  assert.deepEqual(third.result.results, [{ threadId: 'fix-929-retry-2', issue: 929, status: 'succeeded' }]);
  assert.equal(third.result.exitCode, 0);
  assert.equal(third.fake.calls.runTirion[0].nightId, `${NIGHT}-r2`);
  assert.deepEqual(retryLines(root).map(resultOf), [
    'fix-929 failed; retrying on fix-929-retry-1',
    'fix-929-retry-1 failed; retrying on fix-929-retry-2',
  ]);
});

test('a failed retry stays failed without retryFailed', async (t) => {
  const root = await failedFirst(t);
  await pass(root, { retryFailed: true, fail: true });
  const { result, runs } = await pass(root);
  assert.deepEqual(result.results, [{ threadId: 'fix-929-retry-1', issue: 929, status: 'failed' }]);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(runs, []);
});

test('at MAX_PASS_RETRIES the failed status stands, logged as no retry left', { timeout: 600_000 }, async (t) => {
  const root = await failedFirst(t);
  for (let k = 1; k <= MAX_PASS_RETRIES; k += 1) {
    const { result, runs } = await pass(root, { retryFailed: true, fail: true });
    assert.deepEqual(runs, [{ threadId: `fix-929-retry-${k}`, input: { issue: 929, retry: k } }], `retry ${k}`);
    assert.deepEqual(result.results, [{ threadId: `fix-929-retry-${k}`, issue: 929, status: 'failed' }], `retry ${k}`);
  }
  const { result, fake, runs } = await pass(root, { retryFailed: true });
  assert.deepEqual(runs, [], 'no tenth retry');
  assert.equal(fake.count('runTirion'), 0);
  assert.deepEqual(result.results, [{ threadId: 'fix-929-retry-9', issue: 929, status: 'failed' }]);
  assert.equal(result.exitCode, 1);
  const last = retryLines(root).at(-1);
  assert.equal(resultOf(last), 'fix-929-retry-9 failed; no retry left');
  assert.equal(last.split('  ')[1], '#929');
  assert.equal(retryLines(root).filter((l) => resultOf(l).endsWith('no retry left')).length, 1);
  assert.equal(retryLines(root).length, MAX_PASS_RETRIES + 1);
  assert.equal((await verifyPass(root, ID)).exitCode, 0);
});

test('a succeeded thread is never retried', async (t) => {
  const root = await setup(t);
  await pass(root);
  const { result, runs } = await pass(root, { retryFailed: true });
  assert.deepEqual(result.results, [{ threadId: 'fix-929', issue: 929, status: 'succeeded' }]);
  assert.deepEqual(runs, []);
  assert.deepEqual(retryLines(root), []);
});

/**
 * createOmega whose getWorkflowState reports { status } for threadId and null for every other id, and whose runWorkflow
 * calls are recorded (and not run).
 */
const statusOmega = (threadId, status, runs, asked) => (...args) => {
  const app = createOmega(...args);
  return new Proxy(app, {
    get(target, key) {
      if (key === 'getWorkflowState') {
        return async (id) => {
          asked.push(id);
          return id === threadId ? { status } : null;
        };
      }
      if (key === 'runWorkflow') {
        return async (workflow, input, options) => {
          runs.push({ threadId: options.threadId, input: structuredClone(input) });
          return { status: 'succeeded' };
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

for (const status of ['refused', 'succeeded']) {
  test(`with retryFailed a '${status}' thread is never retried: nothing runs, no retry line, the status stands`, async (t) => {
    const root = await setup(t);
    const runs = [];
    const asked = [];
    const { result } = await pass(root, { retryFailed: true, deps: { createOmega: statusOmega('fix-929', status, runs, asked) } });
    assert.deepEqual(runs, [], 'runWorkflow is never called');
    assert.deepEqual(result.results, [{ threadId: 'fix-929', issue: 929, status }]);
    assert.equal(result.exitCode, status === 'succeeded' ? 0 : 1);
    assert.deepEqual(retryLines(root), []);
    assert.ok(!runs.some((r) => r.threadId === 'fix-929-retry-1'), 'no fix-929-retry-1 is started');
    assert.ok(asked.includes('fix-929'), 'the item\'s thread was looked up');
    assert.deepEqual(lastPassSteps(root), ['fix_start', 'fix_stop'], 'a finished thread logs nothing of its own');
  });
}

test('the failed thread is left as it was: its run records are unchanged by the retry', async (t) => {
  const root = await failedFirst(t);
  const before = await threadRecords(root, 'fix-929');
  assert.ok(before.length > 0);
  assert.ok(before.every((r) => r.status === 'failed'));
  await pass(root, { retryFailed: true });
  assert.deepEqual(await threadRecords(root, 'fix-929'), before);
  assert.ok((await threadRecords(root, 'fix-929-retry-1')).some((r) => r.status === 'succeeded'));
});

test('exitCode follows the retried result across items; a succeeded item next to it is left alone', async (t) => {
  const root = await setup(t, [929, 933]);
  const items = [item(929), item(933)];
  const first = await pass(root, { items, tirion: [{ kind: 'throw' }, { kind: 'ok' }] });
  assert.deepEqual(statuses(first.result), [['fix-929', 929, 'failed'], ['fix-933', 933, 'succeeded']]);
  assert.equal(first.result.exitCode, 1);

  const { result, runs } = await pass(root, { items, retryFailed: true });
  assert.deepEqual(runs, [{ threadId: 'fix-929-retry-1', input: { issue: 929, retry: 1 } }]);
  assert.deepEqual(statuses(result), [['fix-929-retry-1', 929, 'succeeded'], ['fix-933', 933, 'succeeded']]);
  assert.equal(result.exitCode, 0);
  assert.equal(resultOf(lines(root).at(-1)), 'done: 2 of 2 issues');
});

for (const retryFailed of [true, false]) {
  test(`a retry thread a crash interrupted is the newest and resumes (retryFailed ${retryFailed}); no other retry starts`, { timeout: 180_000 }, async (t) => {
    const root = await failedFirst(t);
    const code = await new Promise((resolve) => {
      execFile(process.execPath, [CRASH_CHILD, root], { timeout: 120_000 }, (error) => resolve(error?.code ?? 0));
    });
    assert.equal(code, 7, 'the child died inside the retry thread\'s Fixer');
    assert.equal(retryLines(root).length, 1, 'the child logged its retry');

    const { result, fake, runs } = await pass(root, { retryFailed });
    assert.deepEqual(runs.map((r) => r.threadId), ['fix-929-retry-1'], 'the interrupted retry resumes; no retry-2');
    assert.deepEqual(result.results, [{ threadId: 'fix-929-retry-1', issue: 929, status: 'succeeded' }]);
    assert.equal(result.exitCode, 0);
    assert.equal(fake.count('runTirion'), 1);
    assert.equal(fake.calls.runTirion[0].nightId, `${NIGHT}-r1`, 'the resumed thread is still retry 1');
    assert.equal(retryLines(root).length, 1, 'no second retry line');
    assert.equal((await verifyPass(root, ID)).exitCode, 0);
  });
}
