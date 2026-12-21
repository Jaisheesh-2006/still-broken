import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile as execFileCb } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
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
    { method: 'equal', expected: '2018-04-01T00:01:00.000Z', line: 6, column: 10 },
    { method: 'strictEqual', expected: 0, line: 10, column: 10 },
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
  assert.deepEqual(result.assertions, [{ method: 'equal', expected: '2018-04-01T00:01:00.000Z', line: 7, column: 10 }]);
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
    { method: 'ok', expected: true, line: 7, column: 10 },
    { method: 'strictEqual', expected: 2, line: 11, column: 10 },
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
  assert.deepEqual(second.assertions, [{ method: 'strictEqual', expected: '1.2.3', line: 6, column: 10 }]);
});

test('plugins resolve from the same version folder', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'plugin.test.cjs');
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
  assert.deepEqual(result.assertions, [{ method: 'strictEqual', expected: 2018, line: 8, column: 10 }]);
});

// --------------------------------------------------------------- time zone

// ICU may report an older alias for a zone (Asia/Kolkata comes back as Asia/Calcutta), so aliases are accepted.
for (const [zone, offset, aliases] of [
  ['UTC', 0, ['UTC']],
  ['Europe/London', 0, ['Europe/London']],
  ['America/New_York', 300, ['America/New_York']],
  ['Asia/Kolkata', -330, ['Asia/Kolkata', 'Asia/Calcutta']],
  ['Asia/Tokyo', -540, ['Asia/Tokyo']],
  ['Etc/GMT-3', -180, ['Etc/GMT-3']],
  ['Etc/GMT+3', 180, ['Etc/GMT+3']],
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
  assert.deepEqual(inTokyo.assertions, [{ method: 'strictEqual', expected: 300, line: 10, column: 10 }]);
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
    { method: 'equal', expected: 1, line: 10, column: 10 },
    { method: 'strictEqual', expected: 'a', line: 11, column: 10 },
    { method: 'deepEqual', expected: { a: 1, b: [1, 2] }, line: 12, column: 10 },
    { method: 'deepStrictEqual', expected: [1, 2], line: 13, column: 10 },
    { method: 'notEqual', expected: 2, line: 14, column: 10 },
    { method: 'notStrictEqual', expected: 'b', line: 15, column: 10 },
    { method: 'notDeepEqual', expected: { a: 2 }, line: 16, column: 10 },
    { method: 'notDeepStrictEqual', expected: [2], line: 17, column: 10 },
    { method: 'match', expected: '/ab+c/i', line: 18, column: 10 },
    { method: 'doesNotMatch', expected: '/ab/', line: 19, column: 10 },
    { method: 'ok', expected: true, line: 20, column: 10 },
    { method: 'ok', expected: true, line: 21, column: 10 },
    { method: 'deepStrictEqual', expected: '2018-04-01T00:01:00.000Z', line: 22, column: 10 },
    { method: 'equal', expected: null, line: 23, column: 10 },
    { method: 'strictEqual', expected: '10', line: 24, column: 10 },
    // assert.throws and assert.ifError are not on the list, so they are skipped.
    // The next three are destructured from node:assert/strict (one under another name) or called on it.
    { method: 'equal', expected: 2, line: 30, column: 3 },
    { method: 'deepEqual', expected: { z: 1 }, line: 31, column: 3 },
    { method: 'strictEqual', expected: 's', line: 32, column: 10 },
  ]);
});

const POSITIONS_SOURCE = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const { equal, strictEqual: same } = require('node:assert/strict');

require('dayjs');

function check(value) {
  assert.equal(value, 'in a function');
}

test('positions', () => {
  assert.equal(1, 1);
  equal(2, 2);
    same(3, 3);
  assert.deepEqual(
    [4],
    [4],
  );
  assert
    .notEqual(
      4,
      5,
    );
  [6, 7].forEach((n) => assert.equal(n, n));
  assert.equal(8, 8); assert.equal(9, 9);
  check('in a function');
});
`;

/** Where `word` stands in a source line (both from 1); `nth` picks a later one on that line. */
function placeOf(source, line, word, nth = 0) {
  let at = -1;
  for (let i = 0; i <= nth; i += 1) at = source.split('\n')[line - 1].indexOf(word, at + 1);
  assert.ok(at >= 0, `${word} on line ${line}`);
  return { line, column: at + 1 };
}

test('line and column: a plain, a destructured and a renamed call, one over several lines, one in a callback or a helper', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'positions.test.cjs', POSITIONS_SOURCE);
  assert.equal(result.outcome, 'passed', JSON.stringify(result.failures));
  const place = (line, word, nth) => placeOf(POSITIONS_SOURCE, line, word, nth);
  assert.deepEqual(result.assertions, [
    { method: 'equal', expected: 1, line: 12, column: 10 },
    { method: 'equal', expected: 2, line: 13, column: 3 },
    { method: 'strictEqual', expected: 3, line: 14, column: 5 },
    { method: 'deepEqual', expected: [4], line: 15, column: 10 },
    { method: 'notEqual', expected: 5, line: 20, column: 6 },
    { method: 'equal', expected: 6, ...place(24, 'equal(') },
    { method: 'equal', expected: 7, ...place(24, 'equal(') },
    { method: 'equal', expected: 8, ...place(25, 'equal(') },
    { method: 'equal', expected: 9, ...place(25, 'equal(', 1) },
    { method: 'equal', expected: 'in a function', line: 8, column: 10 },
  ]);
});

test('line and column: null when the call does not come from the test file', async (t) => {
  const env = await setup(t);
  // A plugin in the version folder that asserts by itself.
  await writeFile(
    path.join(env.versionDir('1.2.3'), 'node_modules', 'dayjs', 'plugin', 'asserting.js'),
    "module.exports = () => {\n  require('node:assert/strict').equal(5, 5);\n};\n",
  );
  const source = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const asserting = require('dayjs/plugin/asserting');

require('dayjs');

test('a call from another file', () => {
  asserting();
  assert.equal(6, 6);
});
`;
  const result = await goSource(env, 'other_file.test.cjs', source);
  assert.equal(result.outcome, 'passed', JSON.stringify(result.failures));
  assert.deepEqual(result.assertions, [
    { method: 'equal', expected: 5, line: null, column: null },
    { method: 'equal', expected: 6, line: 9, column: 10 },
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

// ------------------------------------------------------------------ nonce

const NONCE = 'abcdefghijklmnop';

/** Harness facts for one passing test, as in the contract's example. */
const PASS_FACTS = {
  version: '1.2.3',
  tz: 'UTC',
  tzOffsetMinutes: 0,
  tzApplied: true,
  events: [{ type: 'pass', name: 't', isFile: false, isSuite: false, skipped: false }],
  assertions: [],
};

/** Harness facts for one test failing on an assertion. */
const FAIL_FACTS = {
  ...PASS_FACTS,
  events: [
    {
      type: 'fail',
      name: 't',
      isFile: false,
      isSuite: false,
      skipped: false,
      failureType: 'testCodeFailure',
      kind: 'assertion',
      message: 'boom',
    },
  ],
};

const line = (nonce, facts) => `${MARKER}${nonce}:${typeof facts === 'string' ? facts : JSON.stringify(facts)}`;
const stdoutOf = (stdout) => async () => ({ stdout, stderr: '' });

test('an injected nonce and one correctly nonced line give the real outcome', async (t) => {
  const env = await setup(t);
  const passed = await go(env, 'passes.test.cjs', {
    nonce: NONCE,
    execFile: stdoutOf(`some output\n${line(NONCE, PASS_FACTS)}\n`),
  });
  assert.equal(passed.outcome, 'passed');
  assert.equal(passed.reason, 'all_passed');
  assert.equal(passed.version, '1.2.3');
  assert.equal(passed.tz, 'UTC');
  assert.equal(passed.tzOffsetMinutes, 0);
  assert.deepEqual(passed.tests, { passed: 1, failed: 0, skipped: 0 });

  const failed = await go(env, 'passes.test.cjs', {
    nonce: NONCE,
    execFile: stdoutOf(`\n${line(NONCE, FAIL_FACTS)}\n`),
  });
  assert.equal(failed.outcome, 'failed_assertion');
  assert.equal(failed.reason, 'assertion_failed');
  assert.deepEqual(failed.tests, { passed: 0, failed: 1, skipped: 0 });
  assert.deepEqual(
    failed.failures.map((f) => [f.name, f.kind]),
    [['t', 'assertion']],
  );
});

test('crashed result_tampered: the one marker line carries a wrong nonce or none', async (t) => {
  const env = await setup(t);
  for (const stdout of [
    `${line('qrstuvwxyz012345', PASS_FACTS)}\n`,
    `${MARKER}${JSON.stringify(PASS_FACTS)}\n`,
    `${line(NONCE.toUpperCase(), PASS_FACTS)}\n`,
    `${line(`${NONCE}x`, PASS_FACTS)}\n`,
    `${MARKER}${NONCE}${JSON.stringify(PASS_FACTS)}\n`,
  ]) {
    const result = await go(env, 'passes.test.cjs', { nonce: NONCE, execFile: stdoutOf(stdout) });
    assertTampered(result);
  }
});

test('crashed result_tampered: a genuine nonced line plus a forged one, in either order', async (t) => {
  const env = await setup(t);
  const genuine = line(NONCE, FAIL_FACTS);
  for (const forged of [line('qrstuvwxyz012345', PASS_FACTS), `${MARKER}${JSON.stringify(PASS_FACTS)}`, genuine]) {
    for (const stdout of [`${genuine}\n${forged}\n`, `${forged}\n${genuine}\n`]) {
      const result = await go(env, 'passes.test.cjs', { nonce: NONCE, execFile: stdoutOf(stdout) });
      assertTampered(result);
    }
  }
});

test('crashed harness_failed: the one nonced line is not valid JSON, or not a JSON object', async (t) => {
  const env = await setup(t);
  for (const body of ['{not json', '', '[1,2]', '"text"', 'null', '42', 'true']) {
    const result = await go(env, 'passes.test.cjs', {
      nonce: NONCE,
      execFile: stdoutOf(`${line(NONCE, body)}\n`),
    });
    assert.equal(result.outcome, 'crashed', body);
    assert.equal(result.reason, 'harness_failed', body);
    assert.equal(result.version, null);
    assert.equal(result.tz, null);
    assert.equal(result.tzOffsetMinutes, null);
    assert.deepEqual(result.tests, NO_TESTS);
    assert.deepEqual(result.failures, []);
    assert.deepEqual(result.assertions, []);
  }
});

test('rejects with a TypeError, and runs nothing, on a bad nonce', async (t) => {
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
    'nonce empty': '',
    'nonce 15 characters': 'a'.repeat(15),
    'nonce 129 characters': 'a'.repeat(129),
    'nonce with a dash': 'abcdefgh-ijklmnop',
    'nonce with a colon': 'abcdefgh:ijklmnop',
    'nonce with a space': 'abcdefgh ijklmnop',
    'nonce with a newline': 'abcdefghijklmnop\n',
    'nonce non-ASCII letters': 'é'.repeat(16),
    'nonce a number': 1234567890123456,
    'nonce an object': {},
    'nonce null': null,
  };
  for (const [label, nonce] of Object.entries(bad)) {
    await assert.rejects(runRepro({ ...good, nonce }), TypeError, label);
  }
  assert.equal(spawned, 0, 'nothing was run');
  await assertEmpty(env.tmpDir);
});

test('accepts nonces of 16 and of 128 letters and digits', async (t) => {
  const env = await setup(t);
  for (const nonce of ['aB3dE6gH9jK2mN5p', 'Z9'.repeat(64)]) {
    const result = await go(env, 'passes.test.cjs', { nonce, execFile: stdoutOf(`${line(nonce, PASS_FACTS)}\n`) });
    assert.equal(result.outcome, 'passed', `nonce of ${nonce.length}`);
  }
});

/** An execFile whose promise has a child with a stdin stub, like the real one; records what reaches stdin. */
function stdinExecFile(record, stdoutFor = () => '') {
  return (file, args, options) => {
    const call = { file, args, options, stdin: [] };
    record.push(call);
    let respond;
    const promise = new Promise((resolve) => {
      respond = resolve;
    });
    promise.child = {
      stdin: {
        on() {
          return this;
        },
        write(chunk) {
          call.stdin.push(String(chunk));
          return true;
        },
        end(chunk) {
          if (chunk !== undefined) call.stdin.push(String(chunk));
          call.ended = true;
          respond({ stdout: stdoutFor(call.stdin.join('')), stderr: '' });
        },
      },
    };
    // If stdin is never closed, answer anyway so the test fails on its assertions rather than hanging.
    setTimeout(() => respond({ stdout: '', stderr: '' }), 2000).unref();
    return promise;
  };
}

test('the nonce goes to the child on stdin, which is then closed, and never into its arguments or environment', async (t) => {
  const env = await setup(t);
  const calls = [];
  const result = await go(env, 'passes.test.cjs', {
    nonce: NONCE,
    execFile: stdinExecFile(calls, (sent) => `${line(sent.trim(), PASS_FACTS)}\n`),
  });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.stdin.join(''), `${NONCE}\n`);
  assert.equal(call.ended, true, 'stdin is closed');
  assert.ok(!JSON.stringify(call.args).includes(NONCE), 'nonce is not in the arguments');
  assert.ok(!JSON.stringify(call.options.env).includes(NONCE), 'nonce is not in the environment');
  assert.equal(result.outcome, 'passed');
});

test('without an injected nonce each run gets a fresh 48-hex-character one', async (t) => {
  const env = await setup(t);
  const calls = [];
  const execFile = stdinExecFile(calls, (sent) => `${line(sent.trim(), PASS_FACTS)}\n`);
  const first = await go(env, 'passes.test.cjs', { execFile });
  const second = await go(env, 'passes.test.cjs', { execFile });
  const sent = calls.map((c) => c.stdin.join('').trim());
  assert.equal(sent.length, 2);
  for (const nonce of sent) assert.match(nonce, /^[0-9a-f]{48}$/);
  assert.notEqual(sent[0], sent[1]);
  assert.equal(first.outcome, 'passed');
  assert.equal(second.outcome, 'passed');
  for (const call of calls) {
    const nonce = call.stdin.join('').trim();
    assert.ok(!JSON.stringify(call.args).includes(nonce));
    assert.ok(!JSON.stringify(call.options.env).includes(nonce));
  }
});

test('a stdin that errors (the child already gone) is not an error for runRepro', async (t) => {
  const env = await setup(t);
  // A real EventEmitter: if runRepro attached no 'error' listener, emit('error') would throw an uncaught EPIPE.
  const seen = { errorListenersAtEnd: null, emitted: false, ended: false };
  const execFile = () => {
    let respond;
    const promise = new Promise((resolve) => {
      respond = resolve;
    });
    const stdin = new EventEmitter();
    stdin.write = () => true;
    stdin.end = () => {
      seen.ended = true;
      seen.errorListenersAtEnd = stdin.listenerCount('error');
      process.nextTick(() => {
        seen.emitted = true;
        stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' }));
        setImmediate(() => respond({ stdout: '', stderr: '' }));
      });
      return stdin;
    };
    promise.child = { stdin };
    // never hang if stdin is never closed
    setTimeout(() => respond({ stdout: '', stderr: '' }), 2000).unref();
    return promise;
  };
  const result = await go(env, 'passes.test.cjs', { execFile });
  assert.equal(seen.ended, true, 'stdin was closed');
  assert.equal(seen.emitted, true, 'the EPIPE was emitted while runRepro waited');
  assert.ok(seen.errorListenersAtEnd >= 1, 'an error listener was attached to stdin before end()');
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'harness_failed');
});

// ----------------------------------------------------------- nonce_unreadable

const NONCE_MARKER = '@@STILL_BROKEN_NONCE_UNREADABLE@@';
const HARNESS = fileURLToPath(new URL('../../src/tools/repro_harness.js', import.meta.url));
const execFileAsync = promisify(execFileCb);

function assertNonceUnreadable(result) {
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'nonce_unreadable');
  assert.equal(result.version, null);
  assert.equal(result.tz, null);
  assert.equal(result.tzOffsetMinutes, null);
  assert.deepEqual(result.tests, NO_TESTS);
  assert.deepEqual(result.failures, []);
  assert.deepEqual(result.assertions, []);
}

test('the harness exports NONCE_PATTERN and NONCE_UNREADABLE_MARKER as stated', async () => {
  const { NONCE_PATTERN, NONCE_UNREADABLE_MARKER } = await import('../../src/tools/repro_harness.js');
  assert.equal(NONCE_UNREADABLE_MARKER, NONCE_MARKER);
  assert.ok(NONCE_PATTERN.test('a'.repeat(16)));
  assert.ok(NONCE_PATTERN.test('A1'.repeat(64)));
  for (const bad of ['', 'a'.repeat(15), 'a'.repeat(129), 'abcdefghijklmno-', 'abcdefghijklmnop\n', ' abcdefghijklmnop']) {
    assert.equal(NONCE_PATTERN.test(bad), false, JSON.stringify(bad));
  }
});

test('crashed nonce_unreadable: no marker on stdout and the nonce-unreadable line on stderr (injected execFile)', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    nonce: NONCE,
    execFile: async () => ({ stdout: 'some noise\n', stderr: `warning first\n${NONCE_MARKER}\n` }),
  });
  assertNonceUnreadable(result);
});

test('the nonce-unreadable line must be a whole stderr line; otherwise harness_failed', async (t) => {
  const env = await setup(t);
  for (const stderr of [`x ${NONCE_MARKER}\n`, `${NONCE_MARKER}x\n`, '']) {
    const result = await go(env, 'passes.test.cjs', { nonce: NONCE, execFile: async () => ({ stdout: '', stderr }) });
    assert.equal(result.reason, 'harness_failed', JSON.stringify(stderr));
  }
});

test('a genuine result line wins over a nonce-unreadable line on stderr (a test cannot turn a real result into it)', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    nonce: NONCE,
    execFile: async () => ({ stdout: `${line(NONCE, PASS_FACTS)}\n`, stderr: `${NONCE_MARKER}\n` }),
  });
  assert.equal(result.outcome, 'passed');
  assert.equal(result.reason, 'all_passed');
});

test('result_tampered is checked before nonce_unreadable', async (t) => {
  const env = await setup(t);
  const result = await go(env, 'passes.test.cjs', {
    nonce: NONCE,
    execFile: async () => ({ stdout: `${line('qrstuvwxyz012345', PASS_FACTS)}\n`, stderr: `${NONCE_MARKER}\n` }),
  });
  assertTampered(result);
});

/** A test that leaves a file when it is loaded, so a run can prove the harness never loaded it. */
const sentinelSource = (sentinel) => `require('node:fs').writeFileSync(${JSON.stringify(sentinel)}, 'loaded');
require('dayjs');
const { test } = require('node:test');
test('loaded', () => {});
`;

test('a real child that gets no nonce on stdin: the harness does not load the test and runRepro says nonce_unreadable', async (t) => {
  const env = await setup(t);
  const sentinel = path.join(env.root, 'loaded.txt');
  const calls = [];
  // The real execFile, but its stdin is closed empty here and the returned promise has no child: no nonce reaches it.
  const execFile = (file, args, options) => {
    const real = execFileAsync(file, args, options);
    real.child.stdin.on('error', () => {});
    real.child.stdin.end();
    calls.push({ file, args });
    return real.then((out) => out, (error) => { throw error; });
  };
  const result = await goSource(env, 'sentinel.test.cjs', sentinelSource(sentinel), { execFile });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, process.execPath);
  assertNonceUnreadable(result);
  assert.ok(result.stderrTail.includes(NONCE_MARKER), result.stderrTail);
  assert.equal(existsSync(sentinel), false, 'the test was never loaded');
});

/**
 * Runs the harness as run_repro starts it (node <harness> <testFile> <configJson>), with `stdinText` as all of its
 * stdin (main gets readNonce()'s result); returns its exit code and output.
 */
function runHarnessMain(env, testFile, stdinText) {
  // The environment run_repro gives the child: NODE_PATH = <versionDir>/node_modules (plus SystemRoot).
  const childEnv = { NODE_PATH: path.join(env.versionDir('1.2.3'), 'node_modules') };
  if (process.env.SystemRoot) childEnv.SystemRoot = process.env.SystemRoot;
  return new Promise((resolve) => {
    const child = execFileCb(
      process.execPath,
      [HARNESS, testFile, JSON.stringify({ tz: 'UTC' })],
      { windowsHide: true, timeout: 30_000, env: childEnv },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText);
  });
}

for (const [name, nonce] of [
  ['an empty nonce', ''],
  ['a nonce shorter than 16', 'abc123'],
  ['a nonce with a dash', 'abcdefgh-ijklmnop'],
  ['a nonce of 129 characters', 'a'.repeat(129)],
]) {
  test(`harness main with ${name}: the marker on stderr, nothing on stdout, exit code 3, the test not loaded`, async (t) => {
    const env = await setup(t);
    const sentinel = path.join(env.root, 'loaded.txt');
    const testFile = path.join(env.root, 'sentinel.test.cjs');
    await writeFile(testFile, sentinelSource(sentinel));
    const out = await runHarnessMain(env, testFile, nonce);
    assert.equal(out.stdout, '', 'nothing on stdout');
    assert.ok(out.stderr.split(/\r?\n/).includes(NONCE_MARKER), JSON.stringify(out.stderr));
    assert.equal(out.code, 3);
    assert.equal(existsSync(sentinel), false, 'the test was never loaded');
  });
}

test('harness main with a valid nonce loads the test and writes the nonced result line', async (t) => {
  const env = await setup(t);
  const sentinel = path.join(env.root, 'loaded.txt');
  const testFile = path.join(env.root, 'sentinel.test.cjs');
  await writeFile(testFile, sentinelSource(sentinel));
  const out = await runHarnessMain(env, testFile, `${NONCE}\n`);
  assert.ok(existsSync(sentinel), 'the test was loaded');
  assert.ok(out.stdout.includes(`\n${MARKER}${NONCE}:`), out.stdout);
  assert.ok(!out.stderr.includes(NONCE_MARKER));
});

test('a real run with an injected nonce gives the real outcome', async (t) => {
  const env = await setup(t);
  const passed = await go(env, 'passes.test.cjs', { nonce: NONCE });
  assert.equal(passed.outcome, 'passed');
  assert.equal(passed.reason, 'all_passed');
  const failed = await go(env, 'fails.test.cjs', { nonce: NONCE, tz: 'Europe/London' });
  assert.equal(failed.outcome, 'failed_assertion');
  assert.equal(failed.reason, 'assertion_failed');
});

// Generated at test time (SonarQube would judge stored copies as real tests).
const NONCE_HIDDEN_SOURCE = `const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

require('dayjs');

const nonce = '${NONCE}';

test('the nonce is in neither the environment nor the arguments, and stdin is drained', () => {
  assert.ok(!JSON.stringify(process.env).includes(nonce), 'env');
  assert.ok(!JSON.stringify(process.argv).includes(nonce), 'argv');
  assert.ok(!JSON.stringify(process.execArgv).includes(nonce), 'execArgv');
  let rest = '';
  try {
    rest = readFileSync(0, 'utf8');
  } catch {
    rest = '';
  }
  assert.ok(!rest.includes(nonce), 'stdin');
});
`;

test('the child test cannot find the nonce in its environment, arguments or stdin', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'nonce_hidden.test.cjs', NONCE_HIDDEN_SOURCE, { nonce: NONCE });
  assert.equal(result.outcome, 'passed', JSON.stringify(result.failures));
  assert.equal(result.reason, 'all_passed');
});

const STDOUT_REPLACED_SOURCE = `const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

// Try to hide the harness's result line.
process.stdout.write = () => true;
console.log = () => {};

test('fails after hiding stdout', () => {
  assert.equal(1, 2);
});
`;

test('failed_assertion: a test that replaces process.stdout.write cannot hide its result line', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'stdout_replaced.test.cjs', STDOUT_REPLACED_SOURCE);
  assert.equal(result.outcome, 'failed_assertion');
  assert.equal(result.reason, 'assertion_failed');
  assert.equal(result.version, '1.2.3');
  assert.deepEqual(result.tests, { passed: 0, failed: 1, skipped: 0 });
  assert.deepEqual(result.assertions, [{ method: 'equal', expected: 2, line: 11, column: 10 }]);
});

const forgedPassSource = (writer) => `const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

require('dayjs');

const facts = ${JSON.stringify(PASS_FACTS)};
const forged = '\\n${MARKER}' + 'guessedguessed00' + ':' + JSON.stringify(facts) + '\\n';
${writer}

test('passes, but forged a nonced-looking result line', () => {
  assert.equal(1, 1);
});
`;

for (const [label, writer] of [
  ['console.log', 'console.log(forged);'],
  ['process.stdout.write', 'process.stdout.write(forged);'],
  ['fs.writeSync to fd 1', 'fs.writeSync(1, forged);'],
  ['on exit', "process.on('exit', () => fs.writeSync(1, forged));"],
]) {
  test(`crashed result_tampered: a passing test that prints a forged marker line (${label})`, async (t) => {
    const env = await setup(t);
    const result = await goSource(env, 'forged_pass.test.cjs', forgedPassSource(writer));
    assertTampered(result);
  });
}

const EXIT_EARLY_SOURCE = `const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('exits before the harness reports', () => {
  assert.equal(1, 1);
  process.exit(0);
});
`;

test('crashed harness_failed: a test that calls process.exit before the harness reports', async (t) => {
  const env = await setup(t);
  const result = await goSource(env, 'exit_early.test.cjs', EXIT_EARLY_SOURCE);
  assert.equal(result.outcome, 'crashed');
  assert.equal(result.reason, 'harness_failed');
});

// ------------------------------------------------------------ readNonce

test('readNonce reads all of stdin, trimmed, with an injected reader', async () => {
  const { readNonce } = await import('../../src/tools/repro_harness.js');
  const calls = [];
  assert.equal(
    readNonce((...args) => {
      calls.push(args);
      return 'a1b2c3d4e5f60718293a4b5c\n';
    }),
    'a1b2c3d4e5f60718293a4b5c',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 0, 'reads file descriptor 0');
  assert.equal(readNonce(() => '  abcdefghijklmnop \r\n'), 'abcdefghijklmnop');
  assert.equal(readNonce(() => ''), '');
  assert.equal(
    readNonce(() => {
      throw new Error('EOF');
    }),
    '',
  );
});

test('the harness marker is the one the result lines use', async () => {
  const { RESULT_MARKER } = await import('../../src/tools/repro_harness.js');
  assert.equal(RESULT_MARKER, MARKER);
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
