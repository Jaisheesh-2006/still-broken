// Black-box tests of src/cli/bisect.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { bisectCommand } from '../../src/cli/bisect.js';

const KEY = '0123456789abcdef';
const env = (extra = {}) => ({
  TIRION_EXE: path.resolve('C:\\t\\tirion.exe'),
  REPRODUCER_MODEL: 'claude-opus-5-5',
  SCEPTIC_MODEL: 'claude-sonnet-5-5',
  TIRION_SESSION_COST_CAP_USD: '1',
  NIGHT_BUDGET_USD: '5',
  AUDIT_LOG_KEY: KEY,
  ...extra,
});

function harness(overrides = {}) {
  const lines = [];
  const runs = [];
  const input = {
    argv: ['--night-id', 'night-2026-12-21'],
    env: env(),
    root: path.resolve('C:\\repo root'),
    now: () => 7,
    print: (line) => lines.push(line),
    printError: (line) => lines.push(line),
    exists: () => true,
    run: async (i) => { runs.push(i); return { exitCode: 0, reason: 'done', issues: [], commits: {} }; },
    ...overrides,
  };
  return { input, runs, text: () => lines.join('\n') };
}

test('the night id, audit key, clock and config reach runBisects; no token is needed', async () => {
  const forkDir = path.resolve('C:\\clones\\dayjs fork');
  const h = harness({ env: env({ FORK_DIR: forkDir }) });
  assert.deepEqual(await bisectCommand(h.input), { exitCode: 0, result: { exitCode: 0, reason: 'done', issues: [], commits: {} } });
  const [run] = h.runs;
  assert.equal(run.nightId, 'night-2026-12-21');
  assert.equal(run.auditKey, KEY);
  assert.equal(run.now, h.input.now);
  assert.equal(run.config.root, h.input.root);
  assert.equal(run.config.forkDir, forkDir);
  assert.ok(!h.text().includes(KEY));
});

for (const exitCode of [0, 1, 2]) {
  test(`runBisects' exit code ${exitCode} and result pass through`, async () => {
    const result = { exitCode, reason: exitCode === 2 ? 'night_already_running' : 'done', issues: [1272], commits: { 1272: 'ab'.repeat(20) } };
    const h = harness({ run: async () => result });
    assert.deepEqual(await bisectCommand(h.input), { exitCode, result });
  });
}

for (const [argv, message] of [
  [[], '--night-id is required'],
  [['--bogus'], 'bad argument --bogus'],
  [['--night-id', 'night-1', 'extra'], 'bad argument extra'],
  [['--night-id'], ''],
  [['--night-id', 'a/b'], ''],
  [['--night-id', 'n'.repeat(58)], ''],
]) {
  test(`bad arguments ${JSON.stringify(argv)}: the usage, exit 2, nothing run`, async () => {
    const h = harness({ argv });
    assert.deepEqual(await bisectCommand(h.input), { exitCode: 2, result: null });
    assert.ok(h.text().includes(message), h.text());
    assert.match(h.text(), /npm run bisect/, 'the usage');
    assert.equal(h.runs.length, 0);
  });
}

test('--night-id of 57 characters is the longest accepted', async () => {
  const h = harness({ argv: ['--night-id', 'n'.repeat(57)] });
  assert.equal((await bisectCommand(h.input)).exitCode, 0);
  assert.equal(h.runs[0].nightId, 'n'.repeat(57));
});

test('a bad environment: one error line each, exit 2, nothing run, no secret printed', async () => {
  const h = harness({ env: env({ TIRION_EXE: undefined, AUDIT_LOG_KEY: 'short' }) });
  assert.deepEqual(await bisectCommand(h.input), { exitCode: 2, result: null });
  const errors = h.text().split('\n').filter((l) => l.startsWith('error: '));
  assert.equal(errors.length, 2, h.text());
  for (const name of ['TIRION_EXE', 'AUDIT_LOG_KEY']) assert.ok(errors.some((l) => l.includes(name)), name);
  assert.equal(h.runs.length, 0);
});
