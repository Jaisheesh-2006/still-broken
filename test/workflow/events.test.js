// Black-box tests of src/workflow/events.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { FileOmegaAuditLogStore } from '@future-agi/omega-core';
import { stepLogEntry, createNightLog, createStepEventHandler } from '../../src/workflow/events.js';
import { openAuditChain, AUDIT_FILE } from '../../src/tools/audit_chain.js';
import { appendLog } from '../../src/tools/log.js';
import { requestsFromLog } from '../../src/tools/budget.js';
import { STEP_IDS } from '../../src/workflow/steps.js';
import { NOW, makeTools, tempRoot, openRunner, defer } from '../fixtures/workflow/fakes.js';

const KEY = '0123456789abcdef-test-key';
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

async function readLines(file) {
  const text = await readFile(file, 'utf8');
  assert.ok(text.endsWith('\n'));
  return text.slice(0, -1).split('\n');
}

async function readEntries(dir) {
  return JSON.parse(await readFile(path.join(dir, AUDIT_FILE), 'utf8')).entries;
}

function verify(dir) {
  return new FileOmegaAuditLogStore(path.join(dir, AUDIT_FILE), Buffer.from(KEY, 'utf8')).verifyChain();
}

// ---------------------------------------------------------------------------
// stepLogEntry
// ---------------------------------------------------------------------------

test('stepLogEntry: a finished step with a pass and a cost (contract example)', () => {
  const entry = stepLogEntry({
    kind: 'workflow.step.finished', nodeId: 'reproducer', nodeKind: 'tool', attempt: 1,
    loopPasses: [{ edgeId: 'judge-reproducer-loop', pass: 2, maxPasses: 2 }],
    step: { status: 'succeeded', output: { content: { summary: 'written attempt 2', costUsd: 0.21 } } },
  });
  assert.deepEqual(entry, { step: 'reproducer', result: 'written attempt 2 [attempt 1, pass 2/2]', costUsd: 0.21, timedOut: false });
});

test('stepLogEntry: the pass comes from the last loopPasses entry', () => {
  const entry = stepLogEntry({
    kind: 'workflow.step.finished', nodeId: 'judge', nodeKind: 'tool', attempt: 1,
    loopPasses: [{ edgeId: 'a', pass: 1, maxPasses: 3 }, { edgeId: 'b', pass: 2, maxPasses: 2 }],
    step: { status: 'succeeded', output: { content: { summary: 'retry x' } } },
  });
  assert.equal(entry.result, 'retry x [attempt 1, pass 2/2]');
});

test('stepLogEntry: a retrying step timeout (contract example)', () => {
  const entry = stepLogEntry({ kind: 'workflow.step.retrying', nodeId: 'sceptic', nodeKind: 'tool', attempt: 1, error: 'Workflow node sceptic timed out after 360000 ms.' });
  assert.deepEqual(entry, { step: 'sceptic', result: 'retrying: Workflow node sceptic timed out after 360000 ms. [attempt 1]', costUsd: 0, timedOut: true });
});

test('stepLogEntry: a failed step', () => {
  assert.deepEqual(stepLogEntry({ kind: 'workflow.step.failed', nodeId: 'clerk', nodeKind: 'tool', attempt: 3, error: 'disk full' }),
    { step: 'clerk', result: 'failed: disk full [attempt 3]', costUsd: 0, timedOut: false });
  assert.equal(stepLogEntry({ kind: 'workflow.step.failed', nodeId: 'clerk', nodeKind: 'tool', attempt: 2, error: 'Workflow node clerk timed out after 60000 ms.' }).timedOut, true);
});

test('stepLogEntry: no summary → the step status; attempt absent → 1', () => {
  const entry = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'judge', nodeKind: 'tool', step: { status: 'succeeded', output: { content: {} } } });
  assert.deepEqual(entry, { step: 'judge', result: 'succeeded [attempt 1]', costUsd: 0, timedOut: false });
});

test('stepLogEntry: a finished step does not count as timed out even if its summary says so', () => {
  const entry = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'judge', nodeKind: 'tool', attempt: 1, step: { status: 'succeeded', output: { content: { summary: 'x timed out after 5 ms' } } } });
  assert.equal(entry.timedOut, false);
});

for (const bad of [-1, NaN, Infinity, '0.5', null]) {
  test(`stepLogEntry: costUsd ${String(bad)} counts 0`, () => {
    const entry = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'sceptic', nodeKind: 'tool', attempt: 1, step: { status: 'succeeded', output: { content: { summary: 's', costUsd: bad } } } });
    assert.equal(entry.costUsd, 0);
  });
}

test('stepLogEntry: summary and error are clipped to 300 characters on one line', () => {
  const long = `line one\nline two ${'y'.repeat(400)}`;
  const finished = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'judge', nodeKind: 'tool', attempt: 1, step: { status: 'succeeded', output: { content: { summary: long } } } });
  assert.ok(!/[\r\n]/.test(finished.result));
  assert.ok(finished.result.endsWith(' [attempt 1]'));
  const text = finished.result.slice(0, -' [attempt 1]'.length);
  assert.ok(text.replace(/…$/, '').length <= 300, `clipped text is ${text.length}`);
  const failed = stepLogEntry({ kind: 'workflow.step.failed', nodeId: 'judge', nodeKind: 'tool', attempt: 1, error: long });
  assert.ok(!/[\r\n]/.test(failed.result));
  assert.ok(failed.result.length < long.length);
});

for (const [label, prefix] of [['no_proof', 'no_proof attempt 1: '], ['Sceptic', 'veto: ']]) {
  test(`stepLogEntry: a ${label} summary keeps its trailing [requests 7] tag whole, so requestsFromLog counts 7`, () => {
    const summary = `${prefix}${'x'.repeat(1000)} [requests 7]`;
    const entry = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'reproducer', nodeKind: 'tool', attempt: 1, step: { status: 'succeeded', output: { content: { summary } } } });
    assert.ok(entry.result.includes(' [requests 7]'), entry.result);
    assert.ok(entry.result.endsWith(' [requests 7] [attempt 1]'), entry.result);
    assert.ok(entry.result.length < 400, `result is ${entry.result.length}`);
    assert.ok(!/[\r\n]/.test(entry.result));
    assert.equal(requestsFromLog(`${entry.result}  $0.1\n`), 7);
  });
}

test('stepLogEntry: a summary without the requests tag is clipped as before', () => {
  const summary = `no_proof attempt 1: ${'x'.repeat(1000)}`;
  const entry = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'reproducer', nodeKind: 'tool', attempt: 1, step: { status: 'succeeded', output: { content: { summary } } } });
  assert.ok(entry.result.endsWith(' [attempt 1]'));
  const text = entry.result.slice(0, -' [attempt 1]'.length);
  assert.ok(text.replace(/…$/, '').length <= 300, `clipped text is ${text.length}`);
  assert.equal(requestsFromLog(entry.result), 0);
});

test('stepLogEntry: null for every other event', () => {
  const step = { status: 'succeeded', output: { content: { summary: 's' } } };
  for (const event of [
    { kind: 'workflow.checkpointed', checkpoint: {} },
    { kind: 'workflow.started' },
    { kind: 'workflow.step.started', nodeId: 'scout', nodeKind: 'tool', attempt: 1 },
    { kind: 'workflow.finished' },
    { kind: 'workflow.step.finished', nodeId: 'input', nodeKind: 'input', attempt: 1, step },
    { kind: 'workflow.step.finished', nodeId: 'final', nodeKind: 'output', attempt: 1, step },
    { kind: 'workflow.step.finished', nodeId: 'scout', nodeKind: 'tool', attempt: 1, step, path: ['child'] },
    { kind: 'workflow.step.finished', nodeKind: 'tool', attempt: 1, step },
  ]) {
    assert.equal(stepLogEntry(event), null, JSON.stringify(event));
  }
});

test('stepLogEntry: an empty path is the run\'s own event', () => {
  const entry = stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'scout', nodeKind: 'tool', attempt: 1, path: [], step: { status: 'succeeded', output: { content: { summary: 'ready' } } } });
  assert.equal(entry.step, 'scout');
});

test('stepLogEntry: a non-object event is a TypeError', () => {
  for (const bad of [null, undefined, 'x', 5]) assert.throws(() => stepLogEntry(bad), TypeError);
});

// ---------------------------------------------------------------------------
// createNightLog
// ---------------------------------------------------------------------------

async function openLog(t, root, nightId = 'night-2026-12-20', now = () => NOW) {
  const dir = path.join(root, 'runs', 'audit', nightId);
  const chain = await openAuditChain({ dir, key: KEY, now });
  defer(t, () => chain.close());
  const log = createNightLog({ runsDir: path.join(root, 'runs'), nightId, chain, now });
  return { dir, chain, log };
}

test('createNightLog: the line in runs/ is byte-identical to the one fingerprinted in the chain', async (t) => {
  const root = await tempRoot(t);
  const { dir, log } = await openLog(t, root);
  const out = await log.write({ issue: 929, step: 'judge', result: 'still_broken fails_today [attempt 1]' });
  const file = path.join(root, 'runs', 'night-2026-12-20.log');
  assert.equal(out.file, file);
  assert.equal(out.line, '2026-12-20T01:02:03Z  #929  judge  still_broken fails_today [attempt 1]  $0.0000');
  assert.equal(await readFile(file, 'utf8'), `${out.line}\n`);
  assert.equal(out.audit.index, 0);
  assert.equal(out.audit.fingerprint, sha256(out.line));
  const [entry] = await readEntries(dir);
  assert.equal(entry.authorization.fingerprint, sha256(out.line));
  assert.equal(entry.authorization.action, 'judge');
  assert.equal(entry.authorization.resourceId, '929');
  assert.equal(log.lines(), 1);
});

test('createNightLog: writes are serialised in call order (log and chain agree)', async (t) => {
  const root = await tempRoot(t);
  const { dir, log } = await openLog(t, root);
  const writes = [];
  for (let i = 0; i < 8; i += 1) writes.push(log.write({ issue: i % 2 ? null : 929, step: `step_${i}`, result: `r${i}`, costUsd: i / 100 }));
  const results = await Promise.all(writes);
  const lines = await readLines(path.join(root, 'runs', 'night-2026-12-20.log'));
  const entries = await readEntries(dir);
  assert.deepEqual(lines, results.map((r) => r.line));
  assert.deepEqual(entries.map((e) => e.authorization.fingerprint), lines.map(sha256));
  assert.deepEqual(results.map((r) => r.audit.index), [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.ok(lines[1].includes('  -  step_1  r1  $0.0100'));
  assert.equal(log.lines(), 8);
  assert.deepEqual(await verify(dir), { ok: true, length: 8 });
});

test('createNightLog: a failed write rejects and does not block later ones', async (t) => {
  const root = await tempRoot(t);
  const { log } = await openLog(t, root);
  const bad = log.write({ issue: 929, step: 'bad step', result: 'x' });
  const good = log.write({ issue: 929, step: 'judge', result: 'ok' });
  await assert.rejects(bad, TypeError);
  const out = await good;
  assert.ok(out.line.includes('  judge  ok  '));
  assert.deepEqual(await readLines(path.join(root, 'runs', 'night-2026-12-20.log')), [out.line]);
  assert.equal(log.lines(), 1);
});

test('createNightLog: a chain error rejects the write after the line was appended', async (t) => {
  const root = await tempRoot(t);
  const chain = { append: async () => { throw new Error('chain broke'); } };
  const log = createNightLog({ runsDir: path.join(root, 'runs'), nightId: 'n1', chain, now: () => NOW });
  await assert.rejects(log.write({ issue: 1, step: 'judge', result: 'x' }), /chain broke/);
  const next = createNightLog({ runsDir: path.join(root, 'runs'), nightId: 'n1', chain: { append: async (e) => ({ index: 0, e }) }, now: () => NOW });
  const out = await next.write({ issue: 1, step: 'judge', result: 'y' });
  assert.equal(out.audit.e.line, out.line);
  assert.equal(out.audit.e.issue, 1);
  assert.equal(out.audit.e.step, 'judge');
});

/** A chain whose k-th append (1-based) fails; counts every call. */
function failingChain(k, error = new Error(`chain broke on line ${k}`)) {
  const calls = [];
  return {
    error,
    calls,
    append: async (entry) => {
      calls.push(entry);
      if (calls.length === k) throw error;
      return { index: calls.length - 1 };
    },
  };
}

/** The real appendLog, wrapped so its calls are counted. */
function countingAppend() {
  const calls = [];
  const fn = async (input) => {
    calls.push(input);
    return appendLog(input);
  };
  return { fn, calls };
}

test('createNightLog: a chain failure on line k latches the log; later writes reject with the same error and touch nothing', async (t) => {
  const root = await tempRoot(t);
  const runsDir = path.join(root, 'runs');
  const k = 3;
  const chain = failingChain(k);
  const append = countingAppend();
  const log = createNightLog({ runsDir, nightId: 'n1', chain, now: () => NOW, appendLog: append.fn });
  assert.equal(log.failure(), null);
  for (let i = 1; i < k; i += 1) await log.write({ issue: 929, step: 'judge', result: `r${i}` });
  assert.equal(log.failure(), null);
  await assert.rejects(log.write({ issue: 929, step: 'judge', result: `r${k}` }), (e) => e === chain.error);
  assert.equal(log.failure(), chain.error);
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(log.write({ issue: 929, step: 'judge', result: `later ${i}` }), (e) => e === chain.error);
  }
  assert.equal(append.calls.length, k, 'appendLog is not called after the latch');
  assert.equal(chain.calls.length, k, 'chain.append is not called after the latch');
  const lines = await readLines(path.join(runsDir, 'n1.log'));
  assert.equal(lines.length, k, 'the log holds exactly k lines (one ahead of the chain)');
  assert.ok(lines[k - 1].includes(`  r${k}  `));
  assert.equal(log.lines(), k - 1, 'only the writes that completed are counted');
  assert.equal(log.failure(), chain.error);
});

test('createNightLog: writes queued before the chain failure reject too, with the same error', async (t) => {
  const root = await tempRoot(t);
  const runsDir = path.join(root, 'runs');
  const chain = failingChain(2);
  const append = countingAppend();
  const log = createNightLog({ runsDir, nightId: 'n2', chain, now: () => NOW, appendLog: append.fn });
  const settled = await Promise.allSettled([1, 2, 3, 4, 5].map((i) => log.write({ issue: null, step: 'night_step', result: `q${i}` })));
  assert.equal(settled[0].status, 'fulfilled');
  for (const s of settled.slice(1)) {
    assert.equal(s.status, 'rejected');
    assert.equal(s.reason, chain.error);
  }
  assert.equal(append.calls.length, 2);
  assert.equal(chain.calls.length, 2);
  assert.equal((await readLines(path.join(runsDir, 'n2.log'))).length, 2);
  assert.equal(log.failure(), chain.error);
});

test('createNightLog: an appendLog failure does not latch; later writes go on', async (t) => {
  const root = await tempRoot(t);
  const runsDir = path.join(root, 'runs');
  const seen = [];
  const chain = { append: async (entry) => { seen.push(entry); return { index: seen.length - 1 }; } };
  let first = true;
  const flaky = async (input) => {
    if (first) {
      first = false;
      throw new Error('disk full');
    }
    return appendLog(input);
  };
  const log = createNightLog({ runsDir, nightId: 'n3', chain, now: () => NOW, appendLog: flaky });
  await assert.rejects(log.write({ issue: 1, step: 'judge', result: 'x' }), /disk full/);
  assert.equal(log.failure(), null);
  assert.equal(seen.length, 0, 'nothing reached the chain');
  const out = await log.write({ issue: 1, step: 'judge', result: 'y' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].line, out.line);
  assert.deepEqual(await readLines(path.join(runsDir, 'n3.log')), [out.line]);
  assert.equal(log.lines(), 1);
  assert.equal(log.failure(), null);
});

test('createNightLog: a bad entry (appendLog TypeError) does not latch either', async (t) => {
  const root = await tempRoot(t);
  const { log } = await openLog(t, root, 'night-bad-entry');
  await assert.rejects(log.write({ issue: 1, step: 'bad step', result: 'x' }), TypeError);
  assert.equal(log.failure(), null);
  await log.write({ issue: 1, step: 'judge', result: 'ok' });
  assert.equal(log.lines(), 1);
});

test('createNightLog: the injected appendLog is used and its line goes to the chain', async (t) => {
  const root = await tempRoot(t);
  const seen = [];
  const chain = { append: async (entry) => { seen.push(entry); return { index: seen.length - 1 }; } };
  const fakeAppend = async (input) => ({ file: 'f', line: `FAKE ${input.step} ${input.result}` });
  const log = createNightLog({ runsDir: root, nightId: 'n', chain, appendLog: fakeAppend });
  const out = await log.write({ issue: null, step: 'night_start', result: 'go' });
  assert.equal(out.line, 'FAKE night_start go');
  assert.deepEqual(seen, [{ line: 'FAKE night_start go', issue: null, step: 'night_start' }]);
});

test('createNightLog: bad chain or appendLog is a TypeError', () => {
  assert.throws(() => createNightLog({ runsDir: 'r', nightId: 'n', chain: {} }), TypeError);
  assert.throws(() => createNightLog({ runsDir: 'r', nightId: 'n', chain: null }), TypeError);
  assert.throws(() => createNightLog({ runsDir: 'r', nightId: 'n', chain: { append: async () => ({}) }, appendLog: 'x' }), TypeError);
});

test('createNightLog: Omega verifies the chain across a restart, and every log line is fingerprinted', async (t) => {
  const root = await tempRoot(t);
  const nightId = 'night-2026-12-20';
  const dir = path.join(root, 'runs', 'audit', nightId);
  const runsDir = path.join(root, 'runs');
  let clock = NOW;
  const now = () => (clock += 1000);
  const first = await openAuditChain({ dir, key: KEY, now });
  const log1 = createNightLog({ runsDir, nightId, chain: first, now });
  await log1.write({ issue: null, step: 'night_start', result: 'start' });
  await log1.write({ issue: 929, step: 'scout', result: 'ready [attempt 1]' });
  await first.close();

  const second = await openAuditChain({ dir, key: KEY, now });
  defer(t, () => second.close());
  const log2 = createNightLog({ runsDir, nightId, chain: second, now });
  const out = await log2.write({ issue: 929, step: 'reproducer', result: 'written [attempt 1]', costUsd: 0.2 });
  assert.equal(out.audit.index, 2);
  assert.deepEqual(await verify(dir), { ok: true, length: 3 });
  const lines = await readLines(path.join(runsDir, `${nightId}.log`));
  const entries = await readEntries(dir);
  assert.deepEqual(entries.map((e) => e.authorization.fingerprint), lines.map(sha256));
});

// ---------------------------------------------------------------------------
// createStepEventHandler
// ---------------------------------------------------------------------------

function fakeLog() {
  const writes = [];
  return { writes, write: async (entry) => { writes.push(entry); return { line: 'x' }; } };
}

const finished = (nodeId, summary, costUsd) => ({
  kind: 'workflow.step.finished', nodeId, nodeKind: 'tool', attempt: 1,
  step: { status: 'succeeded', output: { content: { summary, ...(costUsd === undefined ? {} : { costUsd }) } } },
});

test('createStepEventHandler: one write per step event, cost reported, checkpoints counted', async () => {
  const log = fakeLog();
  const order = [];
  const costs = [];
  const onEvent = createStepEventHandler({
    issue: 929,
    log: { write: async (e) => { order.push(`write:${e.step}`); return log.write(e); } },
    onStepCost: async (c) => { order.push(`cost:${c}`); costs.push(c); },
  });
  await onEvent({ kind: 'workflow.started' });
  await onEvent({ kind: 'workflow.checkpointed', checkpoint: {} });
  await onEvent({ kind: 'workflow.checkpointed', checkpoint: {}, path: [] });
  await onEvent({ kind: 'workflow.checkpointed', checkpoint: {}, path: ['child'] });
  await onEvent({ kind: 'workflow.step.started', nodeId: 'scout', nodeKind: 'tool', attempt: 1 });
  await onEvent(finished('scout', 'ready'));
  await onEvent(finished('reproducer', 'written attempt 1', 0.21));
  await onEvent(finished('sceptic', 'no veto: ok', 0.05));
  await onEvent(finished('judge', 'still_broken fails_today', 0));
  assert.deepEqual(log.writes, [
    { issue: 929, step: 'scout', result: 'ready [attempt 1]', costUsd: 0 },
    { issue: 929, step: 'reproducer', result: 'written attempt 1 [attempt 1]', costUsd: 0.21 },
    { issue: 929, step: 'sceptic', result: 'no veto: ok [attempt 1]', costUsd: 0.05 },
    { issue: 929, step: 'judge', result: 'still_broken fails_today [attempt 1]', costUsd: 0 },
  ]);
  assert.deepEqual(costs, [0.21, 0.05]);
  assert.deepEqual(order.slice(1, 3), ['write:reproducer', 'cost:0.21']);
  const stats = onEvent.stats();
  assert.equal(stats.lines, 4);
  assert.equal(stats.checkpoints, 2);
  assert.equal(stats.timeouts, 0);
  assert.ok(Math.abs(stats.costUsd - 0.26) < 1e-9);
});

test('createStepEventHandler: a step timeout calls onTimeout after the line is written', async () => {
  const order = [];
  const onEvent = createStepEventHandler({
    issue: 933,
    log: { write: async (e) => { order.push(`write:${e.step}`); return {}; } },
    onTimeout: async (info) => { order.push(info); },
  });
  await onEvent({ kind: 'workflow.step.retrying', nodeId: 'sceptic', nodeKind: 'tool', attempt: 1, error: 'Workflow node sceptic timed out after 360000 ms.' });
  await onEvent({ kind: 'workflow.step.retrying', nodeId: 'scout', nodeKind: 'tool', attempt: 1, error: 'GitHub unreachable' });
  assert.deepEqual(order, [
    'write:sceptic',
    { issue: 933, step: 'sceptic', result: 'retrying: Workflow node sceptic timed out after 360000 ms. [attempt 1]' },
    'write:scout',
  ]);
  assert.equal(onEvent.stats().timeouts, 1);
});

test('createStepEventHandler: log or callback errors reject the handler', async () => {
  const broken = createStepEventHandler({ issue: 1, log: { write: async () => { throw new Error('log broke'); } } });
  await assert.rejects(broken(finished('scout', 'ready')), /log broke/);
  const costFails = createStepEventHandler({ issue: 1, log: fakeLog(), onStepCost: () => { throw new Error('cost broke'); } });
  await assert.rejects(costFails(finished('reproducer', 'w', 0.1)), /cost broke/);
  const timeoutFails = createStepEventHandler({ issue: 1, log: fakeLog(), onTimeout: async () => { throw new Error('kill broke'); } });
  await assert.rejects(timeoutFails({ kind: 'workflow.step.failed', nodeId: 'scout', nodeKind: 'tool', attempt: 3, error: 'x timed out after 1 ms' }), /kill broke/);
});

test('createStepEventHandler: bad input is a TypeError', () => {
  const log = fakeLog();
  assert.throws(() => createStepEventHandler({ issue: 0, log }), TypeError);
  assert.throws(() => createStepEventHandler({ issue: '929', log }), TypeError);
  assert.throws(() => createStepEventHandler({ issue: 929, log: {} }), TypeError);
  assert.throws(() => createStepEventHandler({ issue: 929, log, onStepCost: 'x' }), TypeError);
  assert.throws(() => createStepEventHandler({ issue: 929, log, onTimeout: 5 }), TypeError);
});

// ---------------------------------------------------------------------------
// With the real Omega engine: one line per step, with attempt and cost; the chain matches.
// ---------------------------------------------------------------------------

test('a real issue run logs one line per step with its attempt and cost, and the chain verifies', async (t) => {
  const root = await tempRoot(t);
  const runner = await openRunner(t, path.join(root, 'runs', 'state', 'workflow.sqlite'));
  const { dir, log } = await openLog(t, root, 'night-e2e');
  let spent = 0;
  const onEvent = createStepEventHandler({ issue: 929, log, onStepCost: (c) => { spent += c; } });
  const { tools } = makeTools();
  const output = await runner.run({ root, tools, onEvent });
  assert.equal(output.status, 'succeeded');

  const lines = await readLines(path.join(root, 'runs', 'night-e2e.log'));
  assert.equal(lines.length, STEP_IDS.length);
  assert.deepEqual(lines.map((l) => l.split('  ')[2]), [...STEP_IDS]);
  for (const line of lines) {
    assert.ok(line.startsWith('2026-12-20T01:02:03Z  #929  '), line);
    assert.match(line, /\[attempt 1[\],]/);
  }
  assert.ok(lines[1].endsWith('$0.2000'), lines[1]);
  assert.equal(lines[6].split('  ')[2], 'sceptic');
  assert.ok(lines[6].endsWith('$0.0500'), lines[6]);
  for (const i of [0, 2, 3, 4, 5, 7, 8, 9]) assert.ok(lines[i].endsWith('$0.0000'), lines[i]);
  // The Tirion steps end their summary with the model requests they used (before the attempt tag).
  assert.match(lines[1], /\[requests 3\]/);
  assert.match(lines[6], /\[requests 1\]/);
  // Gate off: open_pr, sonar_gate and publish log one skipped line each.
  assert.match(lines[3], /^\S+ {2}#929 {2}open_pr {2}skipped gate_off/);
  assert.match(lines[4], /^\S+ {2}#929 {2}sonar_gate {2}skipped gate_off/);
  assert.match(lines[8], /^\S+ {2}#929 {2}publish {2}none gate_off/);
  const stats = onEvent.stats();
  assert.equal(stats.lines, 10);
  assert.ok(stats.checkpoints > 0);
  assert.equal(stats.timeouts, 0);
  assert.ok(Math.abs(stats.costUsd - 0.25) < 1e-9);
  assert.ok(Math.abs(spent - 0.25) < 1e-9);
  const entries = await readEntries(dir);
  assert.deepEqual(entries.map((e) => e.authorization.fingerprint), lines.map(sha256));
  assert.deepEqual(await verify(dir), { ok: true, length: 10 });
});

// Keep appendLog imported for the contract's default (createNightLog without appendLog uses the real one).
test('createNightLog without appendLog writes the same line the real appendLog would', async (t) => {
  const root = await tempRoot(t);
  const { log } = await openLog(t, root, 'night-x');
  const out = await log.write({ issue: 7, step: 'tirion', result: 'ok', costUsd: 0.12345 });
  const other = await appendLog({ runsDir: path.join(root, 'other'), nightId: 'night-x', issue: 7, step: 'tirion', result: 'ok', costUsd: 0.12345, now: () => NOW });
  assert.equal(out.line, other.line);
});
