// Child-process side of run_repro. Started as `node repro_harness.js <testFile> <configJson>`.
// It only collects facts; run_repro.js decides the outcome from them.
import assert from 'node:assert';
import strictAssert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { run } from 'node:test';
import { fileURLToPath } from 'node:url';

/** Prefix of the single stdout line that carries the harness result as JSON. */
export const RESULT_MARKER = '@@STILL_BROKEN_REPRO@@';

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

/**
 * Wraps the assertion methods of each module so every call is recorded in `sink` before it runs.
 * @param {object[]} modules  e.g. [require('node:assert'), require('node:assert/strict')].
 * @param {Array<{ method: string, expected: unknown }>} sink
 */
export function recordAssertions(modules, sink) {
  for (const mod of modules) {
    for (const method of [...COMPARE_METHODS, 'ok']) {
      const original = mod[method];
      if (typeof original !== 'function') continue;
      mod[method] = function recorded(...args) {
        sink.push({ method, expected: method === 'ok' ? true : toJsonSafe(args[1]) });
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
 * Runs the test file in this process and prints one RESULT_MARKER line.
 * @param {string} testFile  Absolute path.
 * @param {{ tz: string }} config
 */
export async function main(testFile, config) {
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
    recordAssertions([assert, strictAssert], result.assertions);
    const stream = run({ files: [testFile], isolation: 'none' });
    stream.on('test:pass', (data) => result.events.push(toEvent('pass', data, testFile)));
    stream.on('test:fail', (data) => result.events.push(toEvent('fail', data, testFile)));
    await new Promise((resolve) => {
      stream.on('end', resolve);
      stream.resume();
    });
  }
  process.stdout.write(`\n${RESULT_MARKER}${JSON.stringify(result)}\n`);
  process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main(path.resolve(process.argv[2]), JSON.parse(process.argv[3]));
}
