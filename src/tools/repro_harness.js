// Child-process side of run_repro. Started as `node repro_harness.js <testFile> <configJson>`, with the run's nonce
// written to its stdin (then stdin is closed). It only collects facts; run_repro.js decides the outcome from them.
import assert from 'node:assert';
import strictAssert from 'node:assert/strict';
import { readFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { run } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getCallSites } from 'node:util';

/**
 * Prefix of the single stdout line that carries the harness result. The full line is
 * `${RESULT_MARKER}${nonce}:${JSON facts}`, where nonce is the run's secret read from stdin.
 */
export const RESULT_MARKER = '@@STILL_BROKEN_REPRO@@';
/** A run's nonce: 16 to 128 ASCII letters and digits (run_repro checks the same rule on its input). */
export const NONCE_PATTERN = /^[A-Za-z0-9]{16,128}$/;
/** The one stderr line the harness writes, instead of loading the test, when stdin gave no valid nonce. */
export const NONCE_UNREADABLE_MARKER = '@@STILL_BROKEN_NONCE_UNREADABLE@@';

// Taken once, when the harness loads and before any test code runs, so a test that later replaces
// process.stdout.write, console, fs.writeSync (even with syncBuiltinESMExports) or JSON.stringify does not
// change how the result line is written.
const writeFd = writeSync;
const stringify = JSON.stringify;
const toBuffer = Buffer.from.bind(Buffer);

/** Writes all of `text` to fd, retrying while a non-blocking pipe is full (EAGAIN). */
function writeAll(fd, text) {
  const buffer = toBuffer(text, 'utf8');
  let offset = 0;
  while (offset < buffer.length) {
    try {
      offset += writeFd(fd, buffer, offset, buffer.length - offset);
    } catch (error) {
      if (error?.code !== 'EAGAIN') throw error;
    }
  }
}

/** Assertion methods whose second argument is the expected value. */
export const COMPARE_METHODS = Object.freeze([
  'equal', 'strictEqual', 'deepEqual', 'deepStrictEqual',
  'notEqual', 'notStrictEqual', 'notDeepEqual', 'notDeepStrictEqual',
  'match', 'doesNotMatch',
]);

/**
 * Makes an assertion's expected value safe for JSON.
 * Date → ISO string, RegExp → String(regexp), undefined → null, BigInt → decimal string,
 * non-finite numbers, functions and symbols → String(value), objects and arrays via JSON.
 * @param {unknown} value
 * @returns {unknown}
 */
export function toJsonSafe(value) {
  if (value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return String(value);
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (value instanceof RegExp) return String(value);
  if (value !== null && typeof value === 'object') {
    try {
      return JSON.parse(JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? v.toString() : v)));
    } catch {
      return String(value);
    }
  }
  return value;
}

/** Where the code that called the recorder stands: { line, column } from 1, or nulls when it is not in `testFile`. */
function callPlace(testFile) {
  const site = getCallSites(3)[2];
  const inTest = typeof site?.scriptName === 'string' && path.basename(site.scriptName) === path.basename(testFile);
  return { line: inTest ? site.lineNumber : null, column: inTest ? site.columnNumber : null };
}

/**
 * Wraps the assertion methods of each module so every call is recorded in `sink` before it runs.
 * @param {object[]} modules  e.g. [require('node:assert'), require('node:assert/strict')].
 * @param {Array<{ method: string, expected: unknown, line: number|null, column: number|null }>} sink
 * @param {string} testFile  Absolute path; line and column are null for a call from any other file.
 */
export function recordAssertions(modules, sink, testFile) {
  for (const mod of modules) {
    for (const method of [...COMPARE_METHODS, 'ok']) {
      const original = mod[method];
      if (typeof original !== 'function') continue;
      mod[method] = function recorded(...args) {
        sink.push({ method, expected: method === 'ok' ? true : toJsonSafe(args[1]), ...callPlace(testFile) });
        return original.apply(this, args);
      };
    }
  }
}

/**
 * True when local time in this process matches `tz` at a winter and a summer instant.
 * An unknown zone name gives false.
 * @param {string} tz
 * @returns {boolean}
 */
export function tzApplied(tz) {
  try {
    const format = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    return [Date.UTC(2024, 0, 15, 12), Date.UTC(2024, 6, 15, 12)].every((at) => {
      const d = new Date(at);
      const parts = Object.fromEntries(format.formatToParts(d).map((p) => [p.type, p.value]));
      const pad = (n) => String(n).padStart(2, '0');
      return Number(parts.year) === d.getFullYear() && Number(parts.month) === d.getMonth() + 1
        && Number(parts.day) === d.getDate() && parts.hour === pad(d.getHours()) && parts.minute === pad(d.getMinutes());
    });
  } catch {
    return false;
  }
}

/** Finds the dayjs version the test file would load, or null. */
function dayjsVersion(testFile) {
  const req = createRequire(testFile);
  try {
    return JSON.parse(readFileSync(req.resolve('dayjs/package.json'), 'utf8')).version ?? null;
  } catch {
    try {
      let dir = path.dirname(req.resolve('dayjs'));
      for (let i = 0; i < 5; i += 1) {
        try {
          const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
          if (pkg.name === 'dayjs') return pkg.version ?? null;
        } catch {
          // keep walking up
        }
        dir = path.dirname(dir);
      }
    } catch {
      // not resolvable
    }
    return null;
  }
}

/** Turns one node:test reporter event into a plain record. */
function toEvent(type, data, testFile) {
  const event = {
    type,
    name: String(data.name),
    nesting: data.nesting,
    isFile: data.name === testFile,
    isSuite: data.details?.type === 'suite',
    skipped: data.skip !== undefined || data.todo !== undefined,
  };
  if (type === 'fail') {
    const error = data.details?.error;
    const cause = error?.cause ?? error;
    event.failureType = error?.failureType ?? null;
    event.kind = cause?.code === 'ERR_ASSERTION' || cause?.name === 'AssertionError' ? 'assertion' : 'error';
    event.message = String(cause?.message ?? cause).slice(0, 500);
  }
  return event;
}

/**
 * Reads the run's nonce: all of stdin up to its end, trimmed. Call it before any test code loads, so the
 * test finds stdin already drained. A missing or unreadable stdin gives ''.
 * @param {(fd: number, encoding: string) => string} [read=readFileSync]
 * @returns {string}
 * @example readNonce(() => 'a1b2c3d4e5f60718293a4b5c\n') // → 'a1b2c3d4e5f60718293a4b5c'
 * @example readNonce(() => { throw new Error('EOF'); }) // → ''
 */
export function readNonce(read = readFileSync) {
  try {
    return String(read(0, 'utf8')).trim();
  } catch {
    return '';
  }
}

/**
 * Runs the test file in this process, then writes exactly one line to file descriptor 1 (stdout):
 * `\n${RESULT_MARKER}${nonce}:${JSON facts}\n`. It is written with fs.writeSync taken when the harness loaded, not
 * with process.stdout.write, so a test that replaces process.stdout.write or console cannot hide or reword it.
 * When nonce does not match NONCE_PATTERN (stdin was unreadable or empty), the test is not loaded at all: it writes
 * `\n${NONCE_UNREADABLE_MARKER}\n` to file descriptor 2 (stderr), nothing to stdout, and sets process.exitCode 3;
 * run_repro then reports crashed 'nonce_unreadable'. main is meant to run as the entry script, started by run_repro
 * with NODE_PATH = <versionDir>/node_modules; dayjs is resolved from the test file, so without it version is null and
 * the test is not loaded.
 * @param {string} testFile  Absolute path.
 * @param {{ tz: string }} config
 * @param {string} [nonce='']  The run's secret, from readNonce(). Never put in process.env, argv or a global.
 * @example await main('/tmp/repro-x/repro.test.cjs', { tz: 'UTC' }, 'a1b2c3d4e5f60718293a4b5c')
 *   // stdout ends with '\n@@STILL_BROKEN_REPRO@@a1b2c3d4e5f60718293a4b5c:{"version":"1.2.3","tz":"UTC",...}\n'
 */
export async function main(testFile, config, nonce = '') {
  if (typeof nonce !== 'string' || !NONCE_PATTERN.test(nonce)) {
    writeAll(2, `\n${NONCE_UNREADABLE_MARKER}\n`);
    process.exitCode = 3;
    return;
  }
  process.env.TZ = config.tz;
  const result = {
    version: dayjsVersion(testFile),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    tzOffsetMinutes: new Date(2024, 0, 1).getTimezoneOffset(),
    tzApplied: tzApplied(config.tz),
    events: [],
    assertions: [],
  };
  if (result.version !== null) {
    recordAssertions([assert, strictAssert], result.assertions, testFile);
    const stream = run({ files: [testFile], isolation: 'none' });
    stream.on('test:pass', (data) => result.events.push(toEvent('pass', data, testFile)));
    stream.on('test:fail', (data) => result.events.push(toEvent('fail', data, testFile)));
    await new Promise((resolve) => {
      stream.on('end', resolve);
      stream.resume();
    });
  }
  const line = `\n${RESULT_MARKER}${nonce}:${stringify(result)}\n`;
  writeAll(1, line);
  process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Read the nonce before the test loads; it lives only in this call's arguments, never in env, argv or a global.
  await main(path.resolve(process.argv[2]), JSON.parse(process.argv[3]), readNonce());
}
