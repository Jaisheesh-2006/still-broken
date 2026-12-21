// Black-box tests of src/workflow/morning_pass.js, written from its JSDoc contract only (tests by subagent).
// The real Omega engine, run store, audit chain and lock in a temp folder; the workflow is the duplicate check's, over fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createOmega } from '@future-agi/omega-core';
import { runMorningPass } from '../../src/workflow/morning_pass.js';
import { buildDupWorkflow } from '../../src/workflow/duplicate_pass.js';
import { NIGHT_LOCK, STATE_DIR, costFromLog, stateFileFor } from '../../src/workflow/night.js';
import { takeLock } from '../../src/tools/audit_chain.js';
import { appendLog } from '../../src/tools/log.js';
import { NOW, tempRoot } from '../fixtures/workflow/fakes.js';
import {
  KEY, NIGHT, dupConfig, linesOf, logFileOf, makeDupTools, near, resultOf, seed, stepOf, verifyPass,
} from '../fixtures/duplicates/fakes.js';

const item = (newer, older = 596) => ({ threadId: `dup-${newer}-${older}`, issue: newer, input: { newer, older } });
const START = 'pairs 1237-596, 1300-596';
const TWO = [item(1237), item(1300)];

async function setup(t) {
  const root = await tempRoot(t, 'still broken pass ');
  for (const issue of [596, 1237, 1300]) await seed(root, issue);
  return root;
}

/** Runs one pass over fakes; `input` overrides runMorningPass's fields. */
async function pass(root, { scenario = {}, ...input } = {}) {
  const fake = makeDupTools(scenario);
  const prints = [];
  const full = {
    nightId: NIGHT, pass: 'dup', root, auditKey: KEY, items: TWO, workflow: buildDupWorkflow({ config: dupConfig(root), tools: fake.tools, now: () => NOW }),
    startLine: START, noun: 'pairs', budgetUsd: 5, now: () => NOW, print: (l) => prints.push(l), ...input,
  };
  return { result: await runMorningPass(full), fake, prints };
}

const statuses = (result) => result.results.map((r) => [r.threadId, r.issue, r.status]);
const linesWith = (root, step) => linesOf(root).filter((l) => stepOf(l) === step);

/** createOmega whose runWorkflow throws for one thread. */
const throwingOmega = (threadId) => (...args) => {
  const app = createOmega(...args);
  return new Proxy(app, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === 'runWorkflow') {
        return (workflow, input, options) => {
          if (options.threadId === threadId) throw new Error('engine exploded');
          return target.runWorkflow(workflow, input, options);
        };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

async function assertLockFree(root) {
  const lock = await takeLock({ lock: path.join(root, NIGHT_LOCK) });
  await lock.release();
}

test('every item runs in order; the result, the log, the files and the chain are the pass\'s own', async (t) => {
  const root = await setup(t);
  const heads = [];
  const { result, fake } = await pass(root, { onAudit: (head) => heads.push(head) });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.results, TWO.map(({ threadId, issue }) => ({ threadId, issue, status: 'succeeded' })));
  assert.ok(near(result.costUsd, 0.1), String(result.costUsd));
  assert.deepEqual(fake.calls.runTirion.map((c) => c.issue), [1237, 1300]);

  const lines = linesOf(root);
  const perItem = ['dup_prove', 'dup_sceptic', 'dup_clerk', 'dup_end'];
  assert.deepEqual(lines.map(stepOf), ['dup_start', ...perItem, ...perItem, 'dup_stop']);
  assert.equal(resultOf(lines[0]), START);
  assert.ok(linesWith(root, 'dup_end').every((l) => l.includes('succeeded')));
  assert.equal(resultOf(lines.at(-1)), 'done: 2 of 2 pairs');
  assert.ok(near(costFromLog(lines.join('\n')), 0.1));

  assert.ok(existsSync(stateFileFor(root, `${NIGHT}-dup`)));
  assert.equal((await verifyPass(root)).exitCode, 0);
  assert.equal(heads.length, lines.length, 'the chain head after every line');
  heads.forEach((head, i) => {
    assert.equal(head.index, heads[0].index + i);
    assert.equal(typeof head.hash, 'string');
  });
  await assertLockFree(root);
});

test('the pass\'s name is in its files and step names; the noun defaults to issues; no items is a clean pass', async (t) => {
  const root = await setup(t);
  const { result } = await pass(root, { pass: 'bisect', items: [], noun: undefined, budgetUsd: null });
  assert.deepEqual(result, { exitCode: 0, reason: 'done', results: [], costUsd: 0 });
  const id = `${NIGHT}-bisect`;
  assert.deepEqual(linesOf(root, id).map(stepOf), ['bisect_start', 'bisect_stop']);
  assert.equal(resultOf(linesOf(root, id).at(-1)), 'done: 0 of 0 issues');
  assert.equal((await verifyPass(root, id)).exitCode, 0);
});

test('the night lock is held: exit 2, the line printed, nothing run or written', async (t) => {
  const root = await setup(t);
  await mkdir(path.join(root, STATE_DIR), { recursive: true });
  const held = await takeLock({ lock: path.join(root, NIGHT_LOCK) });
  try {
    const { result, fake, prints } = await pass(root);
    assert.equal(result.exitCode, 2);
    assert.equal(result.reason, 'night_already_running');
    assert.deepEqual(result.results, []);
    assert.ok(prints.some((l) => l.startsWith('error: night_already_running (')), JSON.stringify(prints));
    assert.equal(fake.count('runRepro'), 0);
    assert.equal(existsSync(logFileOf(root)), false);
  } finally {
    await held.release();
  }
});

test('the budget reached: the next item is not started, budget_stop is logged, exit 0', async (t) => {
  const root = await setup(t);
  const { result, fake } = await pass(root, { budgetUsd: 0.05 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'budget');
  assert.deepEqual(statuses(result), [['dup-1237-596', 1237, 'succeeded']]);
  assert.equal(fake.count('runTirion'), 1);
  assert.equal(linesWith(root, 'budget_stop').length, 1);
  assert.equal(resultOf(linesOf(root).at(-1)), 'budget: 1 of 2 pairs');
  assert.equal((await verifyPass(root)).exitCode, 0);
});

test('a restart counts what the log says was spent, so the budget still stops it', async (t) => {
  const root = await setup(t);
  await pass(root, { items: [item(1237)] });
  const { result, fake } = await pass(root, { items: [item(1300)], budgetUsd: 0.05 });
  assert.equal(result.reason, 'budget');
  assert.ok(near(result.costUsd, 0.05), String(result.costUsd));
  assert.deepEqual(result.results, []);
  assert.equal(fake.count('runRepro'), 0);
});

test('without a budget nothing stops the pass', async (t) => {
  const root = await setup(t);
  const { result } = await pass(root, { budgetUsd: null });
  assert.equal(result.reason, 'done');
  assert.equal(result.results.length, 2);
});

test('a finished thread, succeeded or failed, is not run again: its status is the result, nothing is logged for it', async (t) => {
  const root = await setup(t);
  await pass(root, { scenario: { sceptic: { '1300-596': [new Error('tirion exploded')] } } });
  const before = linesOf(root).length;
  const asked = [];
  const { result, fake } = await pass(root, { skip: (i) => { asked.push(i.threadId); return null; } });
  assert.deepEqual(statuses(result), [['dup-1237-596', 1237, 'succeeded'], ['dup-1300-596', 1300, 'failed']]);
  assert.equal(result.exitCode, 1);
  assert.equal(fake.count('runRepro') + fake.count('runTirion'), 0);
  assert.deepEqual(linesOf(root).slice(before).map(stepOf), ['dup_start', 'dup_stop']);
  assert.deepEqual(asked, [], 'skip is asked only for an item that would run');
  assert.ok(near(result.costUsd, 0.05), String(result.costUsd));
});

test('skip: a string leaves the item out and is logged; null runs it; asked just before each item', async (t) => {
  const root = await setup(t);
  const seen = [];
  const ref = {};
  ref.fake = makeDupTools();
  const { result } = await pass(root, {
    workflow: buildDupWorkflow({ config: dupConfig(root), tools: ref.fake.tools }),
    items: [item(1300), item(1237)],
    skip: async (i) => {
      seen.push([i.threadId, ref.fake.count('runTirion')]);
      return i.issue === 1237 ? 'already settled' : null;
    },
  });
  assert.equal(result.exitCode, 0, 'a skip is no failure');
  assert.deepEqual(statuses(result), [['dup-1300-596', 1300, 'succeeded'], ['dup-1237-596', 1237, 'skipped']]);
  assert.deepEqual(seen, [['dup-1300-596', 0], ['dup-1237-596', 1]]);
  const [line, ...more] = linesWith(root, 'dup_skip');
  assert.equal(more.length, 0);
  assert.equal(line.split('  ')[1], '#1237');
  assert.equal(resultOf(line), 'already settled');
});

test('a failing thread gives exit 1 and the next item still runs', async (t) => {
  const root = await setup(t);
  const { result } = await pass(root, { scenario: { sceptic: { '1237-596': [new Error('tirion exploded')] } } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.reason, 'done');
  assert.deepEqual(statuses(result), [['dup-1237-596', 1237, 'failed'], ['dup-1300-596', 1300, 'succeeded']]);
  assert.ok(linesWith(root, 'dup_end')[0].includes('failed'));
  assert.equal((await verifyPass(root)).exitCode, 0);
});

test('a throw is logged as issue_error with status error, and the next item still runs', async (t) => {
  const root = await setup(t);
  const { result } = await pass(root, { deps: { createOmega: throwingOmega('dup-1237-596') } });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(statuses(result), [['dup-1237-596', 1237, 'error'], ['dup-1300-596', 1300, 'succeeded']]);
  const [line] = linesWith(root, 'issue_error');
  assert.ok(line.includes('engine exploded') && line.includes('#1237'), line);
  assert.equal((await verifyPass(root)).exitCode, 0);
  await assertLockFree(root);
});

test('a log line a crash left unchained is added to the chain before the start line', async (t) => {
  const root = await setup(t);
  await pass(root, { items: [item(1237)] });
  const before = linesOf(root).length;
  await appendLog({ runsDir: path.join(root, 'runs'), nightId: `${NIGHT}-dup`, issue: 1300, step: 'dup_prove', result: 'both fail', now: () => NOW });
  assert.equal((await verifyPass(root)).exitCode, 1);
  const { result } = await pass(root);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(linesOf(root).slice(before, before + 3).map(stepOf), ['dup_prove', 'log_recovered', 'dup_start']);
  assert.equal((await verifyPass(root)).exitCode, 0);
});

for (const name of ['openStore', 'openAuditChain']) {
  test(`${name} failing passes through and the lock is released`, async (t) => {
    const root = await setup(t);
    await assert.rejects(pass(root, { deps: { [name]: async () => { throw new Error('disk gone'); } } }), /disk gone/);
    await assertLockFree(root);
    assert.equal((await pass(root)).result.exitCode, 0, 'the next pass runs');
  });
}

test('undefined deps are ignored', async (t) => {
  const root = await setup(t);
  const { result } = await pass(root, { items: [], deps: { readText: undefined, takeLock: undefined, openStore: undefined, createOmega: undefined } });
  assert.equal(result.reason, 'done');
});

// Input is checked first (order of work, 1), so these are refused before the lock, the log or the store is touched.
for (const [name, patch] of [
  ['a missing workflow', { workflow: undefined }], ['a missing startLine', { startLine: undefined }],
  ['a missing auditKey', { auditKey: undefined }], ['a skip that is not a function', { skip: 'x' }],
]) {
  test(`${name} is a TypeError and writes nothing`, async (t) => {
    const root = await tempRoot(t);
    await assert.rejects(pass(root, patch), TypeError);
    assert.equal(existsSync(path.join(root, 'runs')), false, 'refused only after files were written');
  });
}

test('bad input is a TypeError and writes nothing', async (t) => {
  const root = await tempRoot(t);
  for (const patch of [
    { nightId: '' }, { nightId: 'a/b' }, { nightId: undefined }, { nightId: 'n'.repeat(61) },
    { pass: 'x' }, { pass: 'Dup' }, { pass: 'ninechars' }, { pass: 'a1' }, { pass: undefined },
    { root: 'relative' }, { root: undefined }, { items: undefined }, { items: [null] }, { items: [{ ...item(5), threadId: '' }] },
    { items: [{ ...item(5), issue: 0 }] }, 
    { budgetUsd: 0 }, { budgetUsd: -1 }, { budgetUsd: Number.NaN }, { budgetUsd: '5' }, { budgetUsd: undefined },
  ]) {
    const name = JSON.stringify(patch, (key, value) => (value === undefined ? 'undefined' : value));
    await assert.rejects(pass(root, patch), TypeError, name);
    assert.equal(existsSync(path.join(root, 'runs')), false, `${name} was refused only after files were written`);
  }
});
