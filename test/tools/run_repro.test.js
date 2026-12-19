import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runRepro } from '../../src/tools/run_repro.js';

const fixtures = fileURLToPath(new URL('../fixtures/run_repro/', import.meta.url));
const testPath = (name) => path.join(fixtures, 'tests', name);

const RESULT_KEYS = [
  'assertions',
  'durationMs',
  'failures',
  'outcome',
  'reason',
  'stderrTail',
  'tests',
  'tz',
  'tzOffsetMinutes',
  'version',
];

/**
 * Builds a scratch area (its path has a space in it, like the paths on the dev machine):
 * fake installed versions made from the fixtures, and an empty tmpDir for the tool to use.
 */
async function setup(t, versions = ['1.2.3']) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'run repro '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tmpDir = path.join(root, 'tmp dir');
  await mkdir(tmpDir);
  for (const version of versions) {
    await cp(
      path.join(fixtures, `dayjs-${version}`),
      path.join(root, 'versions', version, 'node_modules', 'dayjs'),
      { recursive: true },
    );
  }
  return { root, tmpDir, versionDir: (version) => path.join(root, 'versions', version) };
}

/** Every result has the same shape, and is plain JSON (it is checkpointed). */
function assertShape(result) {
  assert.deepEqual(Object.keys(result).sort(), RESULT_KEYS);
  assert.ok(['passed', 'failed_assertion', 'crashed'].includes(result.outcome));
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.version === null || typeof result.version === 'string');
  assert.ok(result.tz === null || typeof result.tz === 'string');
  assert.ok(result.tzOffsetMinutes === null || Number.isFinite(result.tzOffsetMinutes));
  for (const key of ['passed', 'failed', 'skipped']) {
    assert.ok(Number.isInteger(result.tests[key]) && result.tests[key] >= 0, `tests.${key}`);
  }
  assert.ok(Array.isArray(result.failures));
  for (const failure of result.failures) {
    assert.equal(typeof failure.name, 'string');
    assert.ok(['assertion', 'error'].includes(failure.kind));
    assert.equal(typeof failure.message, 'string');
    assert.ok(failure.message.length <= 500, 'failure message is capped at 500 characters');
  }
  assert.ok(Array.isArray(result.assertions));
  assert.ok(Number.isFinite(result.durationMs) && result.durationMs >= 0);
  assert.equal(typeof result.stderrTail, 'string');
  assert.ok(result.stderrTail.length <= 2000);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
}

async function assertEmpty(dir) {
  assert.deepEqual(await readdir(dir), [], `${dir} should be empty afterwards`);
}

/** Runs one fixture test against fake version 1.2.3 and checks the shape and that tmpDir is clean. */
async function go(env, file, extra = {}) {
  const result = await runRepro({
    testFile: testPath(file),
    versionDir: env.versionDir('1.2.3'),
    expectedVersion: '1.2.3',
    tmpDir: env.tmpDir,
    ...extra,
  });
  assertShape(result);
  await assertEmpty(env.tmpDir);
  return result;
}

/** Writes a deliberately broken test into the scratch area (not stored, so SonarQube never sees it), then runs it via go(). */
async function goSource(env, name, source, extra = {}) {
  const file = path.join(env.root, name);
  await writeFile(file, source);
  return go(env, name, { ...extra, testFile: file });
}

const NO_TESTS = { passed: 0, failed: 0, skipped: 0 };

// The three sources below are generated, not stored, because SonarQube would judge them as real tests.
const NO_TESTS_SOURCE = `require('dayjs');

function helper() {
  return 1;
}

helper();
`;

const TOP_LEVEL_THROW_SOURCE = `require('dayjs');

throw new Error('load boom');
`;

const MIXED_ERROR_SOURCE = `const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('assertion one', () => {
  assert.equal(1, 2);
});

test('type problem', () => {
  throw new TypeError('second failure is not an assertion');
});

test('fine', () => {
  assert.ok(true);
});
`;

// ---------------------------------------------------------------- outcomes

test('passed: every test passes', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
  assert.equal(result.version, '1.2.3');
  assert.deepEqual(result.tests, { passed: 2, failed: 0, skipped: 0 });
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.assertions, [
    { method: 'equal', expected: '2018-04-01T00:01:00.000Z' },
    { method: 'strictEqual', expected: 0 },
  ]);
});

test('passed: skipped tests do not stop it passing', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes_with_skip.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
  assert.deepEqual(result.tests, { passed: 1, failed: 0, skipped: 1 });
});

test('failed_assertion: an AssertionError fails the test', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'fails.test.cjs', { tz: 'Europe/London' });
  assert.equal(result.outcome, 'failed_assertion');
  assert.equal(result.reason, 'assertion_failed');
  assert.equal(result.version, '1.2.3');
  assert.equal(result.tz, 'Europe/London');
  assert.equal(result.tzOffsetMinutes, 0);
  assert.deepEqual(result.tests, { passed: 0, failed: 1, skipped: 0 });
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].name, 'parses');
  assert.equal(result.failures[0].kind, 'assertion');
  assert.ok(result.failures[0].message.length > 0);
  // A failing assertion is recorded too.
  assert.deepEqual(result.assertions, [{ method: 'equal', expected: '2018-04-01T00:01:00.000Z' }]);
});

test('counts passed, failed, skipped and todo tests; only failing tests are listed', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'mixed.test.cjs');
  assert.equal(result.outcome, 'failed_assertion');
  assert.equal(result.reason, 'assertion_failed');
  assert.deepEqual(result.tests, { passed: 1, failed: 1, skipped: 2 });
  assert.deepEqual(
    result.failures.map((f) => [f.name, f.kind]),
    [['bad', 'assertion']],
  );
  assert.deepEqual(result.assertions, [
    { method: 'ok', expected: true },
    { method: 'strictEqual', expected: 2 },
  ]);
});

test('crashed no_tests: the file defines no tests', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'no_tests.test.cjs', NO_TESTS_SOURCE);
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'no_tests');
  assert.deepEqual(result.tests, NO_TESTS);
  assert.deepEqual(result.failures, []);
});

test('crashed no_tests: every test is skipped or todo', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'skipped_only.test.cjs');
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'no_tests');
  assert.equal(result.tests.passed, 0);
  assert.equal(result.tests.failed, 0);
  assert.equal(result.tests.skipped, 3);
});

test('crashed error: a TypeError is not an assertion failure', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'type_error.test.cjs');
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'error');
  assert.deepEqual(result.tests, { passed: 1, failed: 1, skipped: 0 });
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].name, 'throws a type error');
  assert.equal(result.failures[0].kind, 'error');
  assert.match(result.failures[0].message, /custom type problem/);
});

test('crashed error: a thrown string', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'thrown_string.test.cjs');
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'error');
  assert.equal(result.tests.failed, 1);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].kind, 'error');
});

test('crashed error: a failing hook', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'hook_failure.test.cjs');
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'error');
  assert.ok(result.failures.length >= 1);
  assert.ok(result.failures.every((f) => f.kind === 'error'));
});

test('crashed error wins when an assertion also failed in another test', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'mixed_error.test.cjs', MIXED_ERROR_SOURCE);
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'error');
  assert.deepEqual(result.tests, { passed: 1, failed: 2, skipped: 0 });
  assert.deepEqual(
    result.failures.map((f) => [f.name, f.kind]),
    [
      ['assertion one', 'assertion'],
      ['type problem', 'error'],
    ],
  );
});

test('failure messages are capped at 500 characters', async (t) => {
  const env = await setup(t);
  const assertionResult = await go(env, 'long_message.test.cjs');
  assert.equal(assertionResult.outcome, 'failed_assertion');
  assert.equal(assertionResult.failures.length, 1);
  assert.equal(assertionResult.failures[0].kind, 'assertion');
  assert.ok(assertionResult.failures[0].message.length > 0);
  assert.ok(assertionResult.failures[0].message.length <= 500);

  const errorResult = await go(env, 'long_error_message.test.cjs');
  assert.equal(errorResult.outcome, 'crashed');
  assert.equal(errorResult.failures.length, 1);
  assert.equal(errorResult.failures[0].kind, 'error');
  assert.ok(errorResult.failures[0].message.length > 0);
  assert.ok(errorResult.failures[0].message.length <= 500);
});

// ------------------------------------------------------------ load errors

test('crashed load_error: syntax error in the test file', async (t) => {
  const env = await setup(t);
  // Generated here, not stored, so the project's lint does not trip over it.
  const file = path.join(env.root, 'syntax_error.test.cjs');
  await writeFile(file, "require('dayjs');\nconst = ;\n");
  const result = await runRepro({
    testFile: file,
    versionDir: env.versionDir('1.2.3'),
    expectedVersion: '1.2.3',
    tmpDir: env.tmpDir,
  });
  assertShape(result);
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'load_error');
  assert.deepEqual(result.tests, NO_TESTS);
  await assertEmpty(env.tmpDir);
});

test('crashed load_error: the test requires a module that does not exist', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'missing_module.test.cjs');
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'load_error');
  assert.equal(result.version, '1.2.3');
});

test('crashed load_error: the test throws at the top level', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'top_level_throw.test.cjs', TOP_LEVEL_THROW_SOURCE);
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'load_error');
  assert.equal(result.version, '1.2.3');
});

// ----------------------------------------------------------- dayjs lookup

test('crashed dayjs_not_found: versionDir has no node_modules at all', async (t) => {
  const env = await setup(t);
  const versionDir = path.join(env.root, 'versions', 'empty');
  await mkdir(versionDir, { recursive: true });
  const result = await go(env, 'passes.test.cjs', { versionDir });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'dayjs_not_found');
  assert.equal(result.version, null);
});

test('crashed dayjs_not_found: node_modules exists but holds no dayjs', async (t) => {
  const env = await setup(t);
  const versionDir = path.join(env.root, 'versions', 'hollow');
  await mkdir(path.join(versionDir, 'node_modules'), { recursive: true });
  const result = await go(env, 'passes.test.cjs', { versionDir });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'dayjs_not_found');
  assert.equal(result.version, null);
});

test('crashed wrong_version: dayjs resolves to another version than expected', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'fails.test.cjs', { expectedVersion: '9.9.9', tz: 'Europe/London' });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'wrong_version');
  assert.equal(result.version, '1.2.3');
});

test('wrong_version is checked before a load error', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'top_level_throw.test.cjs', TOP_LEVEL_THROW_SOURCE, { expectedVersion: '9.9.9' });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'wrong_version');
  assert.equal(result.version, '1.2.3');
});

test('require("dayjs") resolves to the given versionDir, whichever version that is', async (t) => {
  const env = await setup(t, ['1.2.3', '2.0.0']);

  const first = await go(env, 'version_marker.test.cjs');
  assert.equal(first.outcome, 'passed');
  assert.equal(first.version, '1.2.3');

  const second = await go(env, 'version_marker.test.cjs', {
    versionDir: env.versionDir('2.0.0'),
    expectedVersion: '2.0.0',
  });
  assert.equal(second.version, '2.0.0');
  assert.equal(second.outcome, 'failed_assertion');
  assert.deepEqual(second.assertions, [{ method: 'strictEqual', expected: '1.2.3' }]);
});

test('plugins resolve from the same version folder', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'plugin.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
  assert.deepEqual(result.assertions, [{ method: 'strictEqual', expected: 2018 }]);
});

// --------------------------------------------------------------- time zone

// ICU may report an older alias for a zone (Asia/Kolkata comes back as Asia/Calcutta), so aliases are accepted.
for (const [zone, offset, aliases] of [
  ['UTC', 0, ['UTC']],
  ['Europe/London', 0, ['Europe/London']],
  ['America/New_York', 300, ['America/New_York']],
  ['Asia/Kolkata', -330, ['Asia/Kolkata', 'Asia/Calcutta']],
  ['Asia/Tokyo', -540, ['Asia/Tokyo']],
]) {
  test(`tz ${zone} is applied and reported (offset ${offset})`, async (t) => {
    const env = await setup(t);
    const result = await go(env, 'passes.test.cjs', { tz: zone });
    assert.equal(result.outcome, 'passed');
    assert.ok(aliases.includes(result.tz), `tz ${result.tz} should be one of ${aliases}`);
    assert.equal(result.tzOffsetMinutes, offset);
  });
}

test('tz defaults to UTC', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs');
  assert.equal(result.tz, 'UTC');
  assert.equal(result.tzOffsetMinutes, 0);
});

test('TZ is already in force while the test file loads', async (t) => {
  const env = await setup(t);
  const inNewYork = await go(env, 'tz_offset_300.test.cjs', { tz: 'America/New_York' });
  assert.equal(inNewYork.outcome, 'passed');
  assert.equal(inNewYork.tzOffsetMinutes, 300);

  const inTokyo = await go(env, 'tz_offset_300.test.cjs', { tz: 'Asia/Tokyo' });
  assert.equal(inTokyo.outcome, 'failed_assertion');
  assert.equal(inTokyo.reason, 'assertion_failed');
  assert.equal(inTokyo.tzOffsetMinutes, -540);
  assert.deepEqual(inTokyo.assertions, [{ method: 'strictEqual', expected: 300 }]);
});

test('process.env.TZ inside the child holds the zone', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'tz_env.test.cjs', { tz: 'Asia/Tokyo' });
  assert.equal(result.outcome, 'passed');
});

test('crashed tz_not_applied: the zone is not a real one', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', { tz: 'Not/AZone' });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'tz_not_applied');
});

test('tz_not_applied is checked before the test outcome', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'fails.test.cjs', { tz: 'Not/AZone' });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'tz_not_applied');
});

// ----------------------------------------------------------------- timeout

test('crashed timeout: the child is killed after timeoutMs', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'infinite_loop.test.cjs', { timeoutMs: 1500 });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'timeout');
  assert.ok(result.durationMs >= 1000, `durationMs ${result.durationMs} is about the timeout`);
  assert.ok(result.durationMs < 20000, `durationMs ${result.durationMs} is not far past the timeout`);
});

// -------------------------------------------------------------- assertions

test('records every listed assert method in call order, with a JSON-safe expected value', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'assertions_all.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.deepEqual(result.assertions, [
    { method: 'equal', expected: 1 },
    { method: 'strictEqual', expected: 'a' },
    { method: 'deepEqual', expected: { a: 1, b: [1, 2] } },
    { method: 'deepStrictEqual', expected: [1, 2] },
    { method: 'notEqual', expected: 2 },
    { method: 'notStrictEqual', expected: 'b' },
    { method: 'notDeepEqual', expected: { a: 2 } },
    { method: 'notDeepStrictEqual', expected: [2] },
    { method: 'match', expected: '/ab+c/i' },
    { method: 'doesNotMatch', expected: '/ab/' },
    { method: 'ok', expected: true },
    { method: 'ok', expected: true },
    { method: 'deepStrictEqual', expected: '2018-04-01T00:01:00.000Z' },
    { method: 'equal', expected: null },
    { method: 'strictEqual', expected: '10' },
    // assert.throws and assert.ifError are not on the list, so they are skipped.
    // The next three are destructured from node:assert/strict (one under another name) or called on it.
    { method: 'equal', expected: 2 },
    { method: 'deepEqual', expected: { z: 1 } },
    { method: 'strictEqual', expected: 's' },
  ]);
});

// ------------------------------------------------------- output and stderr

test("the test's console output does not disturb the result", async (t) => {
  const env = await setup(t);
  const result = await go(env, 'console_noise.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
  assert.deepEqual(result.tests, { passed: 1, failed: 0, skipped: 0 });
  assert.match(result.stderrTail, /warn-line-from-test/);
  assert.doesNotMatch(result.stderrTail, /STDOUT-NOISE-MARKER/);
});

test('stderrTail keeps only the last 2000 characters', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'stderr_big.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.ok(result.stderrTail.length <= 2000);
  assert.ok(result.stderrTail.trimEnd().endsWith('END_MARKER'));
});

test('stderrTail is empty when the child wrote nothing to stderr', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs');
  assert.equal(result.stderrTail, '');
});

// ------------------------------------------------------------- environment

test("the parent's environment does not reach the child", async (t) => {
  const env = await setup(t);
  process.env.NS_RUN_REPRO_CANARY = 'leaked';
  t.after(() => {
    delete process.env.NS_RUN_REPRO_CANARY;
  });
  const result = await go(env, 'env_canary.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
});

test('runs with the default tmpDir when none is given', async (t) => {
  const env = await setup(t);
  const result = await runRepro({
    testFile: testPath('passes.test.cjs'),
    versionDir: env.versionDir('1.2.3'),
    expectedVersion: '1.2.3',
  });
  assertShape(result);
  assert.equal(result.outcome, 'passed');
});

// -------------------------------------------------------- injected execFile

test('crashed harness_failed: the child produced no result', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    execFile: async () => ({ stdout: '', stderr: '' }),
  });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'harness_failed');
});

test('crashed harness_failed: the child could not be started', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    execFile: async () => {
      throw Object.assign(new Error('spawn failed'), { code: 'ENOENT', stdout: '', stderr: '' });
    },
  });
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'harness_failed');
});

test('stderrTail is the last 2000 characters of the child stderr', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    execFile: async () => ({ stdout: '', stderr: 'a'.repeat(1000) + 'b'.repeat(2000) }),
  });
  assert.equal(result.stderrTail, 'b'.repeat(2000));
});

test('starts the real node binary with a minimal environment and a copy of the test', async (t) => {
  const env = await setup(t);
  const testFile = testPath('passes.test.cjs');
  const original = await readFile(testFile, 'utf8');
  const calls = [];
  let copies = null;

  const result = await go(env, 'passes.test.cjs', {
    execFile: async (file, args, options) => {
      calls.push({ file, args, options });
      // While the child "runs", tmpDir holds one fresh folder that holds a copy of the test.
      const entries = await readdir(env.tmpDir, { recursive: true, withFileTypes: true });
      copies = [];
      for (const entry of entries.filter((e) => e.isFile())) {
        copies.push(await readFile(path.join(entry.parentPath, entry.name), 'utf8'));
      }
      return { stdout: '', stderr: '' };
    },
  });

  assert.equal(result.reason, 'harness_failed');
  assert.equal(calls.length, 1);
  const [{ file, args, options }] = calls;
  assert.equal(file, process.execPath);
  assert.ok(Array.isArray(args), 'arguments are an array, never a shell string');
  assert.ok(!args.includes(testFile), 'the original test file is not run in place');
  assert.ok(copies.includes(original), 'a copy of the test file was in tmpDir while the child ran');

  const allowed = new Set(['node_path', 'systemroot', 'node_v8_coverage']);
  const keys = Object.keys(options.env);
  assert.ok(keys.every((key) => allowed.has(key.toLowerCase())), `unexpected env keys: ${keys}`);
  const nodePathKey = keys.find((key) => key.toLowerCase() === 'node_path');
  assert.equal(
    path.resolve(options.env[nodePathKey]),
    path.resolve(env.versionDir('1.2.3'), 'node_modules'),
  );
});

// ---------------------------------------------------------- result_tampered

const MARKER = '@@STILL_BROKEN_REPRO@@';

/** A tampered result trusts nothing from the child. */
function assertTampered(result) {
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'result_tampered');
  assert.equal(result.version, null);
  assert.equal(result.tz, null);
  assert.equal(result.tzOffsetMinutes, null);
  assert.deepEqual(result.tests, NO_TESTS);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.assertions, []);
}

test('crashed result_tampered: a failing test that prints its own passed marker line on exit', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'marker_forgery.test.cjs');
  assertTampered(result);
  assert.notEqual(result.outcome, 'passed');
  assert.notEqual(result.reason, 'all_passed');
});

test('crashed result_tampered: a marker line printed at load time, before the harness reports', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'marker_forgery_early.test.cjs', { tz: 'Asia/Tokyo' });
  assertTampered(result);
});

test('result_tampered keeps durationMs and stderrTail', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'marker_forgery.test.cjs');
  assertTampered(result);
  assert.ok(Number.isFinite(result.durationMs) && result.durationMs >= 0);
  assert.equal(typeof result.stderrTail, 'string');
});

test('a marker that is not at the start of a line is only noise, not tampering', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'marker_mid_line.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
  assert.equal(result.version, '1.2.3');
  assert.deepEqual(result.tests, { passed: 1, failed: 0, skipped: 0 });
});

test('crashed result_tampered: an injected execFile whose stdout has two marker lines', async (t) => {
  const env = await setup(t);
  const good = {
    version: '1.2.3',
    tz: 'UTC',
    tzOffsetMinutes: 0,
    tests: { passed: 1, failed: 0, skipped: 0 },
    failures: [],
    assertions: [{ method: 'equal', expected: 1 }],
  };
  const result = await go(env, 'passes.test.cjs', {
    execFile: async () => ({
      stdout: `${MARKER}${JSON.stringify(good)}\n${MARKER}${JSON.stringify(good)}\n`,
      stderr: 'some stderr',
    }),
  });
  assertTampered(result);
  assert.equal(result.stderrTail, 'some stderr');
});

test('crashed result_tampered: two marker lines among other output, even when they differ', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    execFile: async () => ({
      stdout: `hello\n${MARKER}{"a":1}\nsome noise\n${MARKER}{"b":2}\n`,
      stderr: '',
    }),
  });
  assertTampered(result);
});

test('result_tampered is also reported when the marker lines are not valid JSON', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    execFile: async () => ({ stdout: `${MARKER}{not json\n${MARKER}also not json\n`, stderr: '' }),
  });
  assertTampered(result);
});

test('result_tampered is checked before harness_failed and before the test outcome', async (t) => {
  const env = await setup(t);
  const failing = await go(env, 'marker_forgery.test.cjs');
  assert.equal(failing.reason, 'result_tampered');
  const noLine = await go(env, 'passes.test.cjs', { execFile: async () => ({ stdout: 'plain text\n', stderr: '' }) });
  assert.equal(noLine.reason, 'harness_failed');
});

// -------------------------------------------------------------- bad input

test('rejects with a TypeError, and runs nothing, on bad input', async (t) => {
  const env = await setup(t);
  let spawned = 0;
  const execFile = async () => {
    spawned += 1;
    return { stdout: '', stderr: '' };
  };
  const good = {
    testFile: testPath('passes.test.cjs'),
    versionDir: env.versionDir('1.2.3'),
    expectedVersion: '1.2.3',
    tmpDir: env.tmpDir,
    execFile,
  };
  const bad = {
    'testFile missing': { testFile: undefined },
    'testFile empty': { testFile: '' },
    'testFile not a string': { testFile: 42 },
    'testFile does not exist': { testFile: path.join(env.root, 'no such file.test.cjs') },
    'versionDir missing': { versionDir: undefined },
    'versionDir empty': { versionDir: '' },
    'versionDir not a string': { versionDir: {} },
    'expectedVersion missing': { expectedVersion: undefined },
    'expectedVersion not a string': { expectedVersion: 123 },
    'expectedVersion has two parts': { expectedVersion: '1.2' },
    'expectedVersion has a v': { expectedVersion: 'v1.2.3' },
    'expectedVersion has a suffix': { expectedVersion: '1.2.3-beta.1' },
    'expectedVersion has four parts': { expectedVersion: '1.2.3.4' },
    'expectedVersion is empty': { expectedVersion: '' },
    'tz not a string': { tz: 123 },
    'tz is an object': { tz: {} },
  };
  for (const [label, override] of Object.entries(bad)) {
    await assert.rejects(runRepro({ ...good, ...override }), TypeError, label);
  }
  assert.equal(spawned, 0, 'nothing was run');
  await assertEmpty(env.tmpDir);
});

test('rejects with a TypeError when there is no input at all', async () => {
  await assert.rejects(runRepro(undefined), TypeError);
});
