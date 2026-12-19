import { execFile as execFileCallback } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { RESULT_MARKER } from './repro_harness.js';
import { isVersion } from './versions.js';

const HARNESS = fileURLToPath(new URL('./repro_harness.js', import.meta.url));

/** Reads the harness result line from the child's stdout: the facts, { tampered: true } for more than one, or null. */
function parseResult(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).filter((line) => line.startsWith(RESULT_MARKER));
  if (lines.length > 1) return { tampered: true };
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines[lines.length - 1].slice(RESULT_MARKER.length));
  } catch {
    return null;
  }
}

/** Applies the outcome rules to the harness's facts. */
function classify(facts, expectedVersion) {
  if (facts.version === null) return ['crashed', 'dayjs_not_found'];
  if (facts.version !== expectedVersion) return ['crashed', 'wrong_version'];
  if (!facts.tzApplied) return ['crashed', 'tz_not_applied'];
  const fileEvents = facts.events.filter((e) => e.isFile);
  if (fileEvents.some((e) => e.type === 'fail')) return ['crashed', 'load_error'];
  const tests = facts.events.filter((e) => !e.isFile && !e.isSuite);
  const ran = tests.filter((e) => !e.skipped);
  if (ran.length === 0) return ['crashed', 'no_tests'];
  const failures = facts.events.filter((e) => e.type === 'fail' && !e.isFile && e.failureType !== 'subtestsFailed');
  if (failures.some((e) => e.kind === 'error')) return ['crashed', 'error'];
  if (failures.length > 0) return ['failed_assertion', 'assertion_failed'];
  return ['passed', 'all_passed'];
}

/**
 * Runs one reproducing test against one installed dayjs version and says how it ended.
 *
 * @param {object} input
 * @param {string} input.testFile        Path of a CommonJS node:test file: it calls test(...) from 'node:test' and asserts
 *                                       with 'node:assert' or 'node:assert/strict'. It does require('dayjs') and
 *                                       require('dayjs/plugin/<name>').
 * @param {string} input.versionDir      Folder from install_version: dayjs is at `<versionDir>/node_modules/dayjs`.
 * @param {string} input.expectedVersion The version require('dayjs') must resolve to (an 'x.y.z' string).
 * @param {string} [input.tz='UTC']     IANA time zone, set as process.env.TZ inside the child before the test loads.
 * @param {number} [input.timeoutMs=30000]
 * @param {Function} [input.execFile]   Promise-style like util.promisify(child_process.execFile); default is the real one.
 * @param {string} [input.tmpDir=os.tmpdir()]
 *
 * Behaviour: the test file is copied into a fresh temporary folder under tmpDir (removed afterwards, whatever happens)
 * and run in a separate Node process (process.execPath) whose environment holds only NODE_PATH =
 * `<versionDir>/node_modules`, plus SystemRoot and NODE_V8_COVERAGE when those are set. So require('dayjs') in the
 * test resolves to versionDir, never to a dayjs elsewhere. The test's console output does not disturb the result.
 *
 * @returns {Promise<{
 *   outcome: 'passed'|'failed_assertion'|'crashed',
 *   reason: string,
 *   version: string|null,          // dayjs version the test resolved; null if not found
 *   tz: string|null,               // the child's resolved zone, Intl.DateTimeFormat().resolvedOptions().timeZone
 *   tzOffsetMinutes: number|null,  // new Date(2024, 0, 1).getTimezoneOffset() in the child: 0 for Europe/London,
 *                                  // 300 for America/New_York, -330 for Asia/Kolkata, -540 for Asia/Tokyo
 *   tests: { passed: number, failed: number, skipped: number },   // skip and todo count as skipped
 *   failures: Array<{ name: string, kind: 'assertion'|'error', message: string }>,  // failing tests only; message ≤ 500 chars
 *   assertions: Array<{ method: string, expected: unknown }>,
 *   durationMs: number,
 *   stderrTail: string             // last ≤ 2000 characters of the child's stderr
 * }>}
 *
 * Outcome and reason, first matching rule wins:
 *   crashed 'timeout'           the child was killed after timeoutMs (e.g. an endless loop).
 *   crashed 'result_tampered'   the child's stdout has more than one line starting with RESULT_MARKER. The harness prints
 *                               exactly one, so a second means the test printed one itself. Nothing from the child is
 *                               trusted then: version, tz and tzOffsetMinutes are null, tests are { passed: 0, failed: 0,
 *                               skipped: 0 }, failures and assertions are []. (durationMs and stderrTail are still set.)
 *   crashed 'harness_failed'    the child produced no result line (e.g. an injected execFile that resolves with empty stdout).
 *   crashed 'dayjs_not_found'   require('dayjs') can't be resolved from the test (e.g. versionDir has no node_modules/dayjs).
 *   crashed 'wrong_version'     dayjs resolves to a version other than expectedVersion.
 *   crashed 'tz_not_applied'    the child's local time does not match tz (e.g. tz 'Not/AZone').
 *   crashed 'load_error'        the test file throws while loading: syntax error, missing module, top-level throw.
 *   crashed 'no_tests'          no test ran: none defined, or every test skipped or todo.
 *   crashed 'error'             a test failed with something other than an assertion error (TypeError, a thrown
 *                               string, a failing hook), even when other tests failed on assertions.
 *   failed_assertion 'assertion_failed'  at least one test failed with an AssertionError from node:assert, and none
 *                               failed with another error.
 *   passed 'all_passed'         every test that ran passed (some may be skipped).
 *
 * assertions: in call order, every call the test made to these methods of node:assert or node:assert/strict
 * (including destructured, e.g. const { equal } = require('node:assert/strict')): equal, strictEqual, deepEqual,
 * deepStrictEqual, notEqual, notStrictEqual, notDeepEqual, notDeepStrictEqual, match, doesNotMatch, with
 * expected = the call's SECOND argument made JSON-safe (Date → its ISO string, RegExp → String(regexp) e.g. '/ab+c/i',
 * undefined → null, BigInt → its decimal string, plain objects and arrays as JSON); and ok, with expected true.
 * Recorded whether the assertion passed or failed.
 *
 * @throws {TypeError} (rejects, runs nothing) when testFile or versionDir is not a non-empty string, testFile does
 *   not exist, expectedVersion is not an 'x.y.z' version, or tz is not a string.
 *
 * @example await runRepro({ testFile: 'fails.test.cjs', versionDir: '<fixtures>/versions/1.2.3', expectedVersion: '1.2.3', tz: 'Europe/London' })
 *   // → { outcome: 'failed_assertion', reason: 'assertion_failed', version: '1.2.3', tz: 'Europe/London', tzOffsetMinutes: 0,
 *   //     tests: { passed: 0, failed: 1, skipped: 0 }, failures: [{ name: 'parses', kind: 'assertion', message: '...' }],
 *   //     assertions: [{ method: 'equal', expected: '2018-04-01T00:01:00.000Z' }], durationMs: 180, stderrTail: '' }
 * @example same test with expectedVersion '9.9.9' → { outcome: 'crashed', reason: 'wrong_version', version: '1.2.3', ... }
 */
export async function runRepro(input) {
  const {
    testFile, versionDir, expectedVersion, tz = 'UTC', timeoutMs = 30000,
    execFile = promisify(execFileCallback), tmpDir = os.tmpdir(),
  } = input ?? {};
  if (typeof testFile !== 'string' || testFile === '') throw new TypeError('testFile must be a non-empty string');
  if (typeof versionDir !== 'string' || versionDir === '') throw new TypeError('versionDir must be a non-empty string');
  if (!existsSync(testFile)) throw new TypeError(`testFile does not exist: ${testFile}`);
  if (!isVersion(expectedVersion)) throw new TypeError(`expectedVersion is not a version: ${expectedVersion}`);
  if (typeof tz !== 'string') throw new TypeError('tz must be a string');

  const started = performance.now();
  const workDir = await mkdtemp(path.join(tmpDir, 'repro-'));
  const copy = path.join(workDir, 'repro.test.cjs');
  const env = { NODE_PATH: path.join(path.resolve(versionDir), 'node_modules') };
  for (const key of ['SystemRoot', 'NODE_V8_COVERAGE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  let stdout;
  let stderr;
  let killed = false;
  try {
    await copyFile(testFile, copy);
    try {
      ({ stdout, stderr } = await execFile(process.execPath, [HARNESS, copy, JSON.stringify({ tz })], {
        env, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      }));
    } catch (error) {
      stdout = error.stdout ?? '';
      stderr = error.stderr ?? '';
      killed = error.killed === true;
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  const parsed = killed ? null : parseResult(stdout);
  const tampered = parsed?.tampered === true;
  const facts = tampered ? null : parsed;
  const events = facts?.events ?? [];
  const tests = events.filter((e) => !e.isFile && !e.isSuite);
  let outcome = 'crashed';
  let reason = 'harness_failed';
  if (killed) reason = 'timeout';
  else if (tampered) reason = 'result_tampered';
  else if (facts) [outcome, reason] = classify(facts, expectedVersion);
  return {
    outcome,
    reason,
    version: facts?.version ?? null,
    tz: facts?.tz ?? null,
    tzOffsetMinutes: facts?.tzOffsetMinutes ?? null,
    tests: {
      passed: tests.filter((e) => e.type === 'pass' && !e.skipped).length,
      failed: tests.filter((e) => e.type === 'fail' && e.failureType !== 'subtestsFailed').length,
      skipped: tests.filter((e) => e.skipped).length,
    },
    failures: events
      .filter((e) => e.type === 'fail' && !e.isFile && !e.isSuite && e.failureType !== 'subtestsFailed')
      .map((e) => ({ name: e.name, kind: e.kind, message: e.message })),
    assertions: facts?.assertions ?? [],
    durationMs: Math.round(performance.now() - started),
    stderrTail: String(stderr ?? '').slice(-2000),
  };
}
