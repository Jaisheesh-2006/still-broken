// Black-box tests of src/cli/fix.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fixCommand } from '../../src/cli/fix.js';

const GITHUB = 'ghp_secret_github_token_value';
const SONAR = 'sqp_secret_sonar_token_value';

const env = (extra = {}) => ({
  TIRION_EXE: path.resolve('C:\\t\\tirion.exe'),
  REPRODUCER_MODEL: 'claude-opus-5-5',
  SCEPTIC_MODEL: 'claude-sonnet-5-5',
  TIRION_SESSION_COST_CAP_USD: '1',
  NIGHT_BUDGET_USD: '5',
  FIX_BUDGET_USD: '4',
  FIX_ISSUE_CAP_USD: '1.5',
  AUDIT_LOG_KEY: '0123456789abcdef',
  GITHUB_TOKEN: GITHUB,
  SONAR_TOKEN: SONAR,
  ...extra,
});

function harness(overrides = {}) {
  const out = [];
  const err = [];
  const runs = [];
  const input = {
    env: env(),
    root: path.resolve('C:\\repo root'),
    now: () => Date.UTC(2026, 11, 20, 1, 2, 3),
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    exists: () => true,
    run: async (fix) => { runs.push(fix); return { exitCode: 0, reason: 'done', issues: [], results: [], costUsd: 0 }; },
    ...overrides,
  };
  return { input, out, err, runs, all: () => [...out, ...err].join('\n') };
}

const ARGV = ['--night-id', 'night-2026-12-20'];

test('no arguments: the usage is printed, exit 2, nothing run', async () => {
  const h = harness();
  const result = await fixCommand({ ...h.input, argv: [] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.out.length + h.err.length >= 1, 'a usage or an error is printed');
  assert.match(h.all(), /--night-id/);
  assert.equal(h.runs.length, 0);
});

for (const argv of [
  ['--night-id'],
  ['--night-id', ''],
  ['--night-id', 'n'.repeat(61)],
  ['--night-id', 'a/b'],
  ['--night-id', '-x'],
  ['--night-id', 'night-1', '--bogus'],
  ['--night-id', 'night-1', 'extra'],
  ['night-1'],
  ['--no-hook'],
]) {
  test(`bad arguments ${JSON.stringify(argv)}: exit 2, nothing run`, async () => {
    const h = harness();
    const result = await fixCommand({ ...h.input, argv });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.out.length + h.err.length >= 1);
    assert.equal(h.runs.length, 0);
  });
}

test('--night-id of 60 characters is the longest accepted', async () => {
  const h = harness();
  const result = await fixCommand({ ...h.input, argv: ['--night-id', 'n'.repeat(60)] });
  assert.equal(result.exitCode, 0);
  assert.equal(h.runs[0].nightId, 'n'.repeat(60));
});

test('the night id, budget, audit key and config reach runFixes', async () => {
  const h = harness();
  const result = await fixCommand({ ...h.input, argv: ARGV });
  assert.equal(result.exitCode, 0);
  assert.equal(h.runs.length, 1);
  const fix = h.runs[0];
  assert.equal(fix.nightId, 'night-2026-12-20');
  assert.equal(fix.budgetUsd, 4, 'the budget is FIX_BUDGET_USD, not NIGHT_BUDGET_USD');
  assert.equal(fix.config.fixIssueCapUsd, 1.5, 'the cap per issue is FIX_ISSUE_CAP_USD');
  assert.equal(fix.auditKey, '0123456789abcdef');
  assert.equal(fix.config.root, h.input.root);
  assert.equal(fix.config.tirionExe, env().TIRION_EXE);
  assert.equal(fix.config.reproducerModel, 'claude-opus-5-5');
  assert.equal(fix.config.scepticModel, 'claude-sonnet-5-5');
  assert.equal(fix.config.costCapUsd, 1);
  assert.equal(fix.config.gate, true, 'a fix counts only through the gate');
  assert.equal(fix.config.token, GITHUB);
  assert.equal(fix.config.sonarToken, SONAR);
});

test('the Fixer\'s model: FIXER_MODEL when set, else the Reproducer\'s', async () => {
  const withModel = harness({ env: env({ FIXER_MODEL: 'claude-sonnet-5-5' }) });
  await fixCommand({ ...withModel.input, argv: ARGV });
  assert.equal(withModel.runs[0].config.fixerModel, 'claude-sonnet-5-5');

  const without = harness();
  await fixCommand({ ...without.input, argv: ARGV });
  const model = without.runs[0].config.fixerModel;
  assert.ok(model === undefined || model === 'claude-opus-5-5', `default is the Reproducer's model: ${model}`);
});

test('the hook guard is on unless --no-hook', async () => {
  const on = harness();
  await fixCommand({ ...on.input, argv: ARGV });
  assert.equal(on.runs[0].config.guardHook, true);

  const off = harness();
  const result = await fixCommand({ ...off.input, argv: [...ARGV, '--no-hook'] });
  assert.equal(result.exitCode, 0);
  assert.equal(off.runs[0].config.guardHook, false);
});

test('optional environment (FORK_DIR, provider profile) reaches the config', async () => {
  const forkDir = path.resolve('C:\\clones\\dayjs fork');
  const h = harness({ env: env({ FORK_DIR: forkDir, TIRION_PROVIDER_PROFILE: 'other' }) });
  await fixCommand({ ...h.input, argv: ARGV });
  assert.equal(h.runs[0].config.forkDir, forkDir);
  assert.equal(h.runs[0].config.providerProfile, 'other');
});

for (const [name, patch, variable] of [
  ['TIRION_EXE missing', { TIRION_EXE: undefined }, 'TIRION_EXE'],
  ['REPRODUCER_MODEL missing', { REPRODUCER_MODEL: '' }, 'REPRODUCER_MODEL'],
  ['a cost cap of 0', { TIRION_SESSION_COST_CAP_USD: '0' }, 'TIRION_SESSION_COST_CAP_USD'],
  ['NIGHT_BUDGET_USD missing', { NIGHT_BUDGET_USD: undefined }, 'NIGHT_BUDGET_USD'],
  ['a short AUDIT_LOG_KEY', { AUDIT_LOG_KEY: 'short' }, 'AUDIT_LOG_KEY'],
]) {
  test(`environment error (${name}): exit 2, the variable is named, nothing run`, async () => {
    const h = harness({ env: env(patch) });
    const result = await fixCommand({ ...h.input, argv: ARGV });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.all().includes(variable), h.all());
    assert.equal(h.runs.length, 0);
  });
}

test('environment error: the two models must differ', async () => {
  const h = harness({ env: env({ SCEPTIC_MODEL: 'claude-opus-5-5' }) });
  const result = await fixCommand({ ...h.input, argv: ARGV });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.all().includes('REPRODUCER_MODEL and SCEPTIC_MODEL must differ'), h.all());
  assert.equal(h.runs.length, 0);
});

test('environment error: TIRION_EXE is checked with exists', async () => {
  const h = harness({ exists: () => false });
  const result = await fixCommand({ ...h.input, argv: ARGV });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.all().includes('TIRION_EXE'), h.all());
  assert.equal(h.runs.length, 0);
});

for (const [name, patch] of [
  ['GITHUB_TOKEN missing', { GITHUB_TOKEN: undefined }],
  ['SONAR_TOKEN missing', { SONAR_TOKEN: undefined }],
  ['both tokens missing', { GITHUB_TOKEN: undefined, SONAR_TOKEN: undefined }],
  ['GITHUB_TOKEN empty', { GITHUB_TOKEN: '' }],
  ['SONAR_TOKEN empty', { SONAR_TOKEN: '' }],
]) {
  test(`token error (${name}): exit 2 with the stated message, nothing run`, async () => {
    const h = harness({ env: env(patch) });
    const result = await fixCommand({ ...h.input, argv: ARGV });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.all().includes('error: the Fixer needs GITHUB_TOKEN and SONAR_TOKEN'), h.all());
    assert.equal(h.runs.length, 0);
  });
}

const BUDGET_ERROR = 'error: FIX_BUDGET_USD must be a number > 0';
const CAP_ERROR = 'error: FIX_ISSUE_CAP_USD must be a number > 0';
const errorLines = (h) => h.all().split('\n').filter((l) => l.startsWith('error:'));

for (const value of [undefined, '', '0', '-1', 'abc']) {
  for (const [variable, message] of [['FIX_BUDGET_USD', BUDGET_ERROR], ['FIX_ISSUE_CAP_USD', CAP_ERROR]]) {
    test(`limit error (${variable} ${JSON.stringify(value)}): exit 2 with the stated message, nothing run`, async () => {
      const h = harness({ env: env({ [variable]: value }) });
      const result = await fixCommand({ ...h.input, argv: ARGV });
      assert.deepEqual(result, { exitCode: 2, result: null });
      assert.deepEqual(errorLines(h), [message]);
      assert.equal(h.runs.length, 0);
    });
  }
}

test('limit errors: both are printed, the budget first', async () => {
  const h = harness({ env: env({ FIX_BUDGET_USD: undefined, FIX_ISSUE_CAP_USD: '0' }) });
  const result = await fixCommand({ ...h.input, argv: ARGV });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.deepEqual(errorLines(h), [BUDGET_ERROR, CAP_ERROR]);
});

test('limit errors: the tokens are checked first', async () => {
  const h = harness({ env: env({ SONAR_TOKEN: undefined, FIX_BUDGET_USD: undefined, FIX_ISSUE_CAP_USD: undefined }) });
  const result = await fixCommand({ ...h.input, argv: ARGV });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.equal(errorLines(h)[0], 'error: the Fixer needs GITHUB_TOKEN and SONAR_TOKEN');
});

test('no secret is ever printed', async () => {
  for (const patch of [{}, { AUDIT_LOG_KEY: 'short' }, { SCEPTIC_MODEL: 'claude-opus-5-5' }, { GITHUB_TOKEN: undefined }]) {
    const h = harness({ env: env(patch) });
    await fixCommand({ ...h.input, argv: ARGV });
    for (const secret of [GITHUB, SONAR, '0123456789abcdef']) assert.ok(!h.all().includes(secret), `a secret was printed: ${h.all()}`);
  }
});

for (const code of [0, 1, 2]) {
  test(`runFixes' exit code ${code} and result pass through`, async () => {
    const fix = {
      exitCode: code,
      reason: code === 2 ? 'night_already_running' : 'done',
      issues: [929],
      results: [{ issue: 929, status: code === 1 ? 'failed' : 'succeeded' }],
      costUsd: 0.3,
    };
    const h = harness({ run: async () => fix });
    const result = await fixCommand({ ...h.input, argv: ARGV });
    assert.equal(result.exitCode, code);
    assert.deepEqual(result.result, fix);
  });
}

test('--retry-failed reaches runFixes as retryFailed: true; without it retryFailed is false', async () => {
  const on = harness();
  const result = await fixCommand({ ...on.input, argv: [...ARGV, '--retry-failed'] });
  assert.equal(result.exitCode, 0);
  assert.equal(on.runs.length, 1);
  assert.equal(on.runs[0].retryFailed, true);

  const off = harness();
  await fixCommand({ ...off.input, argv: ARGV });
  assert.equal(off.runs[0].retryFailed, false, 'false, not left out');
});

test('--retry-failed goes with --no-hook, in any order', async () => {
  for (const argv of [[...ARGV, '--retry-failed', '--no-hook'], ['--no-hook', '--retry-failed', ...ARGV], ['--retry-failed', ...ARGV]]) {
    const h = harness();
    const result = await fixCommand({ ...h.input, argv });
    assert.equal(result.exitCode, 0, JSON.stringify(argv));
    assert.equal(h.runs[0].retryFailed, true, JSON.stringify(argv));
    assert.equal(h.runs[0].nightId, 'night-2026-12-20');
    assert.equal(h.runs[0].config.guardHook, !argv.includes('--no-hook'), JSON.stringify(argv));
  }
});

test('--retry-failed without --night-id, or with a value, is a usage error and runs nothing', async () => {
  for (const argv of [['--retry-failed'], [...ARGV, '--retry-failed', 'yes'], [...ARGV, '--retry-failed=true']]) {
    const h = harness();
    const result = await fixCommand({ ...h.input, argv });
    assert.deepEqual(result, { exitCode: 2, result: null }, JSON.stringify(argv));
    assert.equal(h.runs.length, 0);
  }
});

test('the usage names --retry-failed', async () => {
  const h = harness();
  await fixCommand({ ...h.input, argv: [] });
  assert.match(h.all(), /--retry-failed/);
});

test('the budget stop result passes through with exit code 0', async () => {
  const fix = { exitCode: 0, reason: 'budget', issues: [929, 933], results: [{ issue: 929, status: 'succeeded' }], costUsd: 5.1 };
  const h = harness({ run: async () => fix });
  const result = await fixCommand({ ...h.input, argv: ARGV });
  assert.deepEqual(result, { exitCode: 0, result: fix });
});
