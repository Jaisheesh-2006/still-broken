import { execFile as execFileCallback } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { NONCE_PATTERN, NONCE_UNREADABLE_MARKER, RESULT_MARKER } from './repro_harness.js';
import { isVersion } from './versions.js';

const HARNESS = fileURLToPath(new URL('./repro_harness.js', import.meta.url));


/**
 * Reads the harness result line from the child's stdout. Returns the facts; { tampered: true } when there is more
 * than one marker line or any marker line that does not carry this run's nonce; or null when there is no marker
 * line at all, or the one nonced line is not valid JSON.
 */
function parseResult(stdout, nonce) {
  const lines = String(stdout ?? '').split(/\r?\n/).filter((line) => line.startsWith(RESULT_MARKER));
  if (lines.length === 0) return null;
  const prefix = `${RESULT_MARKER}${nonce}:`;
  if (lines.length > 1 || !lines[0].startsWith(prefix)) return { tampered: true };
  try {
    const facts = JSON.parse(lines[0].slice(prefix.length));
    return facts !== null && typeof facts === 'object' && !Array.isArray(facts) ? facts : null;
  } catch {
    return null;
  }
}

/** Writes the nonce to the child's stdin and closes it. A child that has already gone (EPIPE) is not an error here. */
function sendNonce(stdin, nonce) {
  if (typeof stdin?.end !== 'function') return;
  stdin.on?.('error', () => {});
  stdin.end(`${nonce}\n`);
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
 *                                       It is called as execFile(process.execPath, [harness, testCopy, configJson], options).
 *                                       When the promise it returns has a `child` with a `stdin` stream (as the real one
 *                                       does), the nonce is written to that stdin and stdin is closed; an injected
 *                                       execFile without one simply gets no nonce.
 * @param {string} [input.tmpDir=os.tmpdir()]
 * @param {string} [input.nonce]         This run's secret: 16 to 128 ASCII letters and digits. Default: a fresh
 *                                       randomBytes(24) as 48 hex characters on every call. Inject it only in tests,
 *                                       so an injected execFile can produce the genuine result line.
 *
 * Behaviour: the test file is copied into a fresh temporary folder under tmpDir (removed afterwards, whatever happens)
 * and run in a separate Node process (process.execPath) whose environment holds only NODE_PATH =
 * `<versionDir>/node_modules`, plus SystemRoot and NODE_V8_COVERAGE when those are set. So require('dayjs') in the
 * test resolves to versionDir, never to a dayjs elsewhere. The test's console output does not disturb the result.
 * The nonce reaches the child only through its stdin, never through its environment or its arguments (so neither
 * process.env nor process.argv shows it). The harness reads stdin to its end before the test loads and writes exactly
 * one result line to stdout: `${RESULT_MARKER}${nonce}:${JSON facts}`. Only that line is trusted.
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
 *   assertions: Array<{ method: string, expected: unknown, line: number|null, column: number|null }>,
 *   durationMs: number,
 *   stderrTail: string             // last ≤ 2000 characters of the child's stderr
 * }>}
 *
 * Outcome and reason, first matching rule wins:
 *   crashed 'timeout'           the child was killed after timeoutMs (e.g. an endless loop).
 *   crashed 'result_tampered'   the child's stdout has at least one line starting with RESULT_MARKER, and either more
 *                               than one such line, or its one such line does not start with
 *                               `${RESULT_MARKER}${nonce}:` (a forged line: no nonce, or a wrong one). The harness prints
 *                               exactly one, with the nonce, so any other marker line means the test printed it. This
 *                               holds even when one of the lines is the genuine nonced one, and whether or not the
 *                               lines are valid JSON. Nothing from the child is trusted then: version, tz and
 *                               tzOffsetMinutes are null, tests are { passed: 0, failed: 0, skipped: 0 }, failures and
 *                               assertions are []. (durationMs and stderrTail are still set.)
 *   crashed 'harness_failed'    no line of the child's stdout starts with RESULT_MARKER, or the one nonced line's JSON
 *                               is invalid or not an object. E.g. an injected execFile that resolves with empty stdout
 *                               or rejects (the child could not start), the child exited early (a test calling
 *                               process.exit), or a test that closed or redirected file descriptor 1 so the harness line
 *                               was lost.
 *                               The same null/empty fields as result_tampered.
 *   crashed 'nonce_unreadable'  no line of stdout starts with RESULT_MARKER and a line of stderr is exactly
 *                               NONCE_UNREADABLE_MARKER: the harness got no valid nonce on stdin and did not load the
 *                               test. The same null/empty fields as result_tampered. (Checked after result_tampered and
 *                               before harness_failed, so a test can never turn a real result into this.)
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
 * Recorded whether the assertion passed or failed. line and column (both from 1) say where in the test file the called
 * method's name stands: the `equal` of `assert.equal(...)` or of a destructured `equal(...)`, also when the call spans
 * lines or sits in a callback; null when the call does not come from the test file. check_test uses them to find the call.
 *
 * @throws {TypeError} (rejects, runs nothing) when testFile or versionDir is not a non-empty string, testFile does
 *   not exist, expectedVersion is not an 'x.y.z' version, tz is not a string, or nonce is given and is not 16 to 128
 *   ASCII letters and digits.
 *
 * A test that tampers with the result (prints its own marker line, or hides or replaces the harness's) only ever gets
 * outcome 'crashed' (result_tampered or harness_failed), never 'passed' or 'failed_assertion', unless it learns the
 * nonce. Known gap: this is not a sandbox. A test that escapes checkProofSource and reaches `process` or `require`
 * runs in the harness's own process, so it can still rewrite the facts before they are written (e.g. patch
 * Array.prototype.push or node:test's events), intercept the low-level write to read the nonce, or read memory
 * through node:inspector.
 *
 * @example await runRepro({ testFile: 'fails.test.cjs', versionDir: '<fixtures>/versions/1.2.3', expectedVersion: '1.2.3', tz: 'Europe/London' })
 *   // → { outcome: 'failed_assertion', reason: 'assertion_failed', version: '1.2.3', tz: 'Europe/London', tzOffsetMinutes: 0,
 *   //     tests: { passed: 0, failed: 1, skipped: 0 }, failures: [{ name: 'parses', kind: 'assertion', message: '...' }],
 *   //     assertions: [{ method: 'equal', expected: '2018-04-01T00:01:00.000Z', line: 6, column: 10 }], durationMs: 180, stderrTail: '' }
 * @example same test with expectedVersion '9.9.9' → { outcome: 'crashed', reason: 'wrong_version', version: '1.2.3', ... }
 * @example a failing test that runs `process.on('exit', () => console.log('@@STILL_BROKEN_REPRO@@{...all passed...}'))`
 *   // → { outcome: 'crashed', reason: 'result_tampered', version: null, tz: null, tzOffsetMinutes: null,
 *   //     tests: { passed: 0, failed: 0, skipped: 0 }, failures: [], assertions: [], durationMs: 150, stderrTail: '' }
 * @example await runRepro({ ...input, nonce: 'abcdefghijklmnop', execFile: async () => ({ stdout:
 *   //   '@@STILL_BROKEN_REPRO@@abcdefghijklmnop:{"version":"1.2.3","tz":"UTC","tzOffsetMinutes":0,"tzApplied":true,
 *   //   "events":[{"type":"pass","name":"t","isFile":false,"isSuite":false,"skipped":false}],"assertions":[]}\n',
 *   //   stderr: '' }) })
 *   // → { outcome: 'passed', reason: 'all_passed', version: '1.2.3', tests: { passed: 1, failed: 0, skipped: 0 }, ... }
 *   // The same stdout with nonce 'qrstuvwxyz012345' (or with no nonce in the line) → crashed 'result_tampered'.
 */
export async function runRepro(input) {
  const {
    testFile, versionDir, expectedVersion, tz = 'UTC', timeoutMs = 30000,
    execFile = promisify(execFileCallback), tmpDir = os.tmpdir(), nonce = randomBytes(24).toString('hex'),
  } = input ?? {};
  if (typeof testFile !== 'string' || testFile === '') throw new TypeError('testFile must be a non-empty string');
  if (typeof versionDir !== 'string' || versionDir === '') throw new TypeError('versionDir must be a non-empty string');
  if (!existsSync(testFile)) throw new TypeError(`testFile does not exist: ${testFile}`);
  if (!isVersion(expectedVersion)) throw new TypeError(`expectedVersion is not a version: ${expectedVersion}`);
  if (typeof tz !== 'string') throw new TypeError('tz must be a string');
  if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) throw new TypeError('nonce must be 16 to 128 letters and digits');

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
      const pending = execFile(process.execPath, [HARNESS, copy, JSON.stringify({ tz })], {
        env, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
      });
      sendNonce(pending?.child?.stdin, nonce);
      ({ stdout, stderr } = await pending);
    } catch (error) {
      stdout = error.stdout ?? '';
      stderr = error.stderr ?? '';
      killed = error.killed === true;
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }

  const parsed = killed ? null : parseResult(stdout, nonce);
  const tampered = parsed?.tampered === true;
  const facts = tampered ? null : parsed;
  const events = facts?.events ?? [];
  const tests = events.filter((e) => !e.isFile && !e.isSuite);
  let outcome = 'crashed';
  let reason = 'harness_failed';
  if (killed) reason = 'timeout';
  else if (tampered) reason = 'result_tampered';
  else if (facts) [outcome, reason] = classify(facts, expectedVersion);
  else if (String(stderr ?? '').split(/\r?\n/).includes(NONCE_UNREADABLE_MARKER)) reason = 'nonce_unreadable';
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
