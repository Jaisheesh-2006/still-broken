// Black-box tests of src/cli/duplicates.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { duplicatesCommand } from '../../src/cli/duplicates.js';

const GITHUB = 'ghp_secret_github_token_value';
const AUDIT_KEY = '0123456789abcdef';
const NOW = Date.UTC(2026, 11, 21, 6, 0, 0);
const ARGV = ['--night-id', 'night-2026-12-20'];
const REFUSED = { exitCode: 2, result: null };

const env = (extra = {}) => ({
  TIRION_EXE: path.resolve('C:\\t\\tirion.exe'),
  REPRODUCER_MODEL: 'claude-opus-5-5',
  SCEPTIC_MODEL: 'claude-sonnet-5-5',
  TIRION_SESSION_COST_CAP_USD: '1',
  NIGHT_BUDGET_USD: '5',
  AUDIT_LOG_KEY: AUDIT_KEY,
  GITHUB_TOKEN: GITHUB,
  ...extra,
});

function harness(overrides = {}) {
  const out = [];
  const err = [];
  const runs = [];
  const input = {
    argv: ARGV,
    env: env(),
    root: path.resolve('C:\\repo root'),
    now: () => NOW,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    exists: () => true,
    run: async (pass) => { runs.push(pass); return { exitCode: 0, reason: 'done', pairs: [], duplicates: {}, costUsd: 0 }; },
    ...overrides,
  };
  return { input, runs, all: () => [...out, ...err].join('\n') };
}

for (const [argv, message] of [
  [[], '--night-id is required'],
  [[...ARGV, '--bogus'], 'bad argument --bogus'],
  [[...ARGV, 'extra'], 'bad argument extra'],
  [['--night-id'], null],
  [['--night-id', ''], null],
  [['--night-id', 'a/b'], null],
  [['--night-id', 'n'.repeat(51)], null],
]) {
  test(`bad arguments ${JSON.stringify(argv)}: the usage, exit 2, nothing run`, async () => {
    const h = harness({ argv });
    assert.deepEqual(await duplicatesCommand(h.input), REFUSED);
    assert.match(h.all(), /--night-id/);
    if (message) assert.ok(h.all().includes(message), h.all());
    assert.equal(h.runs.length, 0);
  });
}

test('--night-id of 50 characters is the longest accepted', async () => {
  const h = harness({ argv: ['--night-id', 'n'.repeat(50)] });
  assert.equal((await duplicatesCommand(h.input)).exitCode, 0);
  assert.equal(h.runs[0].nightId, 'n'.repeat(50));
});

test('the night id, budget, audit key, clock and config reach runDuplicates; no SONAR_TOKEN is needed', async () => {
  const h = harness();
  assert.equal((await duplicatesCommand(h.input)).exitCode, 0);
  assert.equal(h.runs.length, 1);
  const [pass] = h.runs;
  assert.equal(pass.nightId, 'night-2026-12-20');
  assert.equal(pass.budgetUsd, 5, 'NIGHT_BUDGET_USD');
  assert.equal(pass.auditKey, AUDIT_KEY);
  assert.equal(pass.now(), NOW);
  assert.equal(pass.config.root, h.input.root);
  assert.equal(pass.config.tirionExe, env().TIRION_EXE);
  assert.equal(pass.config.scepticModel, 'claude-sonnet-5-5');
  assert.equal(pass.config.costCapUsd, 1);
  assert.equal(pass.config.token, GITHUB);
});

for (const token of [undefined, '']) {
  test(`GITHUB_TOKEN ${JSON.stringify(token)}: exit 2 with the stated message, nothing run`, async () => {
    const h = harness({ env: env({ GITHUB_TOKEN: token }) });
    assert.deepEqual(await duplicatesCommand(h.input), REFUSED);
    assert.ok(h.all().split('\n').includes('error: the duplicate check needs GITHUB_TOKEN'), h.all());
    assert.equal(h.runs.length, 0);
  });
}

test('a bad environment: one error line per problem, exit 2, nothing run', async () => {
  const h = harness({ env: env({ NIGHT_BUDGET_USD: '0', AUDIT_LOG_KEY: 'short' }) });
  assert.deepEqual(await duplicatesCommand(h.input), REFUSED);
  const errors = h.all().split('\n').filter((l) => l.startsWith('error: '));
  assert.equal(errors.length, 2, h.all());
  assert.ok(errors[0].includes('NIGHT_BUDGET_USD') && errors[1].includes('AUDIT_LOG_KEY'), h.all());
  assert.equal(h.runs.length, 0);
});

test('TIRION_EXE is checked with exists', async () => {
  const h = harness({ exists: () => false });
  assert.deepEqual(await duplicatesCommand(h.input), REFUSED);
  assert.ok(h.all().includes('TIRION_EXE'), h.all());
  assert.equal(h.runs.length, 0);
});

test('no secret is ever printed', async () => {
  for (const patch of [{}, { AUDIT_LOG_KEY: 'short-key' }, { SCEPTIC_MODEL: 'claude-opus-5-5' }, { TIRION_EXE: undefined }]) {
    const h = harness({ env: env(patch) });
    await duplicatesCommand(h.input);
    for (const secret of [GITHUB, AUDIT_KEY, 'short-key']) assert.ok(!h.all().includes(secret), h.all());
  }
});

for (const exitCode of [0, 1, 2]) {
  test(`runDuplicates' exit code ${exitCode} and result pass through`, async () => {
    const result = { exitCode, reason: exitCode === 2 ? 'night_already_running' : 'done', pairs: [], duplicates: { 1237: 596 }, costUsd: 0.05 };
    const h = harness({ run: async () => result });
    assert.deepEqual(await duplicatesCommand(h.input), { exitCode, result });
  });
}
