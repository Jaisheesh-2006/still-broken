// Black-box tests of src/cli/night.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { nightCommand } from '../../src/cli/night.js';
import { defaultNightId, runNight, stateFileFor } from '../../src/workflow/night.js';
import { NOW, makeTools, tempRoot } from '../fixtures/workflow/fakes.js';

const env = () => ({
  TIRION_EXE: path.resolve('C:\\t\\tirion.exe'),
  REPRODUCER_MODEL: 'claude-opus-5-5',
  SCEPTIC_MODEL: 'claude-sonnet-5-5',
  TIRION_SESSION_COST_CAP_USD: '1',
  NIGHT_BUDGET_USD: '5',
  AUDIT_LOG_KEY: '0123456789abcdef',
});

function harness(overrides = {}) {
  const out = [];
  const err = [];
  const runs = [];
  const reads = [];
  const input = {
    env: env(),
    root: path.resolve('C:\\repo root'),
    now: () => NOW,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    exists: () => true,
    readText: async (file) => { reads.push(file); return '[{"issue":929,"verdict":"secret-verdict-x"},{"issue":933,"note":"n"}]'; },
    run: async (night) => { runs.push(night); return { exitCode: 0, reason: 'done', counts: {}, costUsd: 0, results: [] }; },
    ...overrides,
  };
  return { input, out, err, runs, reads };
}

test('no arguments: usage on printError, exit 2, nothing run', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: [] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.length >= 1);
  assert.equal(h.runs.length, 0);
});

for (const argv of [
  ['--issues', '929', '--dev'], ['--issues', 'abc'], ['--hours', '2'], ['--issues', '1', '--hours', '30'], ['--bogus'],
  ['--issues', '929', '--night-id', 'n'.repeat(65)], ['--issues', '929', '--night-id', 'a/b'],
]) {
  test(`bad arguments ${JSON.stringify(argv)}: exit 2`, async () => {
    const h = harness();
    const result = await nightCommand({ ...h.input, argv });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.err.length >= 1);
    assert.equal(h.runs.length, 0);
  });
}

test('--issues runs the night with the parsed options, the env config and the default night id', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929,933', '--hours', '2'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.result.reason, 'done');
  assert.equal(h.runs.length, 1);
  const night = h.runs[0];
  assert.deepEqual(night.issues, [929, 933]);
  assert.equal(night.hours, 2);
  assert.equal(night.nightId, defaultNightId(NOW));
  assert.equal(night.nightBudgetUsd, 5);
  assert.equal(night.auditKey, '0123456789abcdef');
  assert.equal(night.config.root, h.input.root);
  assert.equal(night.config.tirionExe, env().TIRION_EXE);
  assert.equal(night.config.reproducerModel, 'claude-opus-5-5');
  assert.equal(night.config.scepticModel, 'claude-sonnet-5-5');
  assert.equal(night.config.costCapUsd, 1);
  assert.equal(h.reads.length, 0, 'dev.json is not read without --dev');
});

test('--night-id is used as given', async () => {
  const h = harness();
  await nightCommand({ ...h.input, argv: ['--issues', '929', '--night-id', 'trial-1'] });
  assert.equal(h.runs[0].nightId, 'trial-1');
});

test('--night-id of 64 characters is accepted', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929', '--night-id', 'n'.repeat(64)] });
  assert.equal(result.exitCode, 0);
  assert.equal(h.runs[0].nightId, 'n'.repeat(64));
});

for (const code of [0, 1, 2]) {
  test(`the night's exit code ${code} and result pass through`, async () => {
    const night = { exitCode: code, reason: code === 2 ? 'night_already_running' : 'done', counts: {}, costUsd: 0, results: [] };
    const h = harness({ run: async () => night });
    const result = await nightCommand({ ...h.input, argv: ['--issues', '929'] });
    assert.equal(result.exitCode, code);
    assert.deepEqual(result.result, night);
  });
}

test('--dev reads only the issue numbers of <root>/eval/dev.json', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--dev'] });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(h.reads, [path.join(h.input.root, 'eval', 'dev.json')]);
  assert.deepEqual(h.runs[0].issues, [929, 933]);
  assert.ok(!JSON.stringify(h.runs[0]).includes('secret-verdict-x'), 'no verdict reaches the night');
});

for (const [name, readText] of [
  ['unreadable', async () => { throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); }],
  ['not JSON', async () => 'nope'],
  ['empty', async () => '[]'],
  ['an object', async () => '{"issue":929}'],
  ['an entry without an issue', async () => '[{"verdict":"x"}]'],
]) {
  test(`--dev with a dev.json that is ${name}: exit 2, nothing run`, async () => {
    const h = harness({ readText });
    const result = await nightCommand({ ...h.input, argv: ['--dev'] });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.err.length >= 1);
    assert.equal(h.runs.length, 0);
  });
}

test('equal models: exit 2 with the stated message, nothing run', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, env: { ...env(), SCEPTIC_MODEL: 'claude-opus-5-5' }, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  // The CLI may prefix each line (it prints 'error: <message>'); the contract fixes only the message.
  assert.ok(h.err.some((line) => line.includes('REPRODUCER_MODEL and SCEPTIC_MODEL must differ')), JSON.stringify(h.err));
  assert.equal(h.runs.length, 0);
});

test('missing environment: one error line per problem, exit 2', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, env: {}, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  for (const name of ['TIRION_EXE', 'REPRODUCER_MODEL', 'SCEPTIC_MODEL', 'NIGHT_BUDGET_USD', 'AUDIT_LOG_KEY']) {
    assert.ok(h.err.some((line) => line.includes(name)), name);
  }
  assert.equal(h.runs.length, 0);
});

test('a TIRION_EXE that does not exist (checked with exists): exit 2', async () => {
  const seen = [];
  const h = harness({ exists: (f) => { seen.push(f); return false; } });
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(seen.includes(env().TIRION_EXE));
  assert.ok(h.err.some((line) => line.includes('TIRION_EXE')));
});

test('end to end with the real runNight and fake tools: exit 0 and the summary line', async (t) => {
  const root = await tempRoot(t, 'still broken cli ');
  const fake = makeTools();
  const printed = [];
  const run = (night) => runNight({
    ...night,
    // Keep worktrees and the fork out of the project; the tools are fakes, so nothing is spawned.
    config: { ...night.config, workRoot: path.join(root, 'work'), forkDir: path.join(root, 'fork') },
    print: (line) => printed.push(line),
    deps: {
      stepTools: fake.tools,
      killLeftovers: async () => ({ found: [], killed: [], failed: [] }),
      resetWorktree: async (i) => ({ outcome: 'clean', dir: i.dir }),
      timeoutSignal: () => new AbortController().signal,
    },
  });
  const h = harness({ root, run });
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929', '--night-id', 'cli-e2e'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.result.reason, 'done');
  assert.ok(printed.includes('night cli-e2e stopped (done): 1 done, 0 skipped, 0 failed, 0 paused, 0 not started; Tirion $0.2500 of $5.0000'),
    JSON.stringify(printed));
  assert.ok(fake.calls.runTirion.length > 0);
  assert.ok(fake.calls.runTirion.every((c) => c.nightId === 'cli-e2e'), 'the --night-id reaches every Tirion call');
  assert.ok(existsSync(stateFileFor(root, 'cli-e2e')), 'the night has its own checkpoint file');
});
