import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

/** A night id's characters: ASCII letters, digits, '.', '_' and '-', starting with a letter or digit. */
export const NIGHT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The longest night id, so a Tirion session id `issue-<n>-<role>-<nightId>` stays within Tirion's 128 characters. */
export const MAX_NIGHT_ID_LENGTH = 64;

/**
 * The project's one night-id rule (log files, audit chains, state files, Tirion session ids, ledger records and PR
 * branches `nightshift/<nightId>/issue-<n>-<kind>`). Pure.
 * True when value is a string of 1 to MAX_NIGHT_ID_LENGTH (64) characters matching NIGHT_ID_PATTERN that also follows
 * git's branch-name rules: it does not contain '..', does not end with '.', and does not end with '.lock' (compared
 * ignoring case, because Windows paths ignore case). Why: the id is part of every PR branch name, and an id git
 * refuses would make every GitHub ref call fail, so every issue would retry and fail all night.
 * @param {unknown} value
 * @returns {boolean}
 * @example isNightId('night-2026-12-21') // → true
 * @example isNightId('trial-2026-12-20b') // → true
 * @example isNightId('a..b') // → false
 * @example isNightId('x.') // → false
 * @example isNightId('x.LOCK') // → false
 * @example isNightId('a/b') // → false
 * @example isNightId('a'.repeat(65)) // → false
 */
export function isNightId(value) {
  if (typeof value !== 'string' || value.length > MAX_NIGHT_ID_LENGTH || !NIGHT_ID_PATTERN.test(value)) return false;
  return !value.includes('..') && !value.endsWith('.') && !value.toLowerCase().endsWith('.lock');
}

/**
 * Formats one log line. Pure.
 * @param {object} entry
 * @param {number} entry.at          Epoch milliseconds.
 * @param {number|null} entry.issue  Issue number, or null for a night-level step.
 * @param {string} entry.step        Step name, e.g. 'run_repro'. Non-empty, no whitespace.
 * @param {string} entry.result      Result text. Every run of CR, LF or tab characters becomes one space; then trimmed.
 * @param {number} [entry.costUsd=0] Finite and >= 0.
 * @returns {string} `<time>  <issue>  <step>  <result>  $<cost>`: fields joined by two spaces, no trailing newline.
 *   time = UTC ISO to the second, ending 'Z' (milliseconds dropped); issue = '#<n>' or '-' for null;
 *   cost = costUsd with 4 decimals.
 * @throws {TypeError} when at is not a finite number; issue is neither null nor a positive integer;
 *   step is not a non-empty string or contains whitespace; result is not a string;
 *   costUsd is negative, NaN or not finite.
 * @example formatLogLine({ at: Date.UTC(2026, 11, 19, 10, 42, 7, 450), issue: 929, step: 'run_repro', result: 'failed_assertion', costUsd: 0 })
 *   // → '2026-12-19T10:42:07Z  #929  run_repro  failed_assertion  $0.0000'
 * @example formatLogLine({ at: 0, issue: null, step: 'night_start', result: 'budget $5\nretries 2' })
 *   // → '1970-01-01T00:00:00Z  -  night_start  budget $5 retries 2  $0.0000'
 * @example formatLogLine({ at: 0, issue: 7, step: 'tirion', result: 'ok', costUsd: 0.12345 })
 *   // → '1970-01-01T00:00:00Z  #7  tirion  ok  $0.1235'
 */
export function formatLogLine(entry) {
  const { at, issue, step, result, costUsd = 0 } = entry ?? {};
  if (typeof at !== 'number' || !Number.isFinite(at)) throw new TypeError('at must be a finite number');
  if (issue !== null && !(Number.isInteger(issue) && issue > 0)) {
    throw new TypeError('issue must be a positive integer or null');
  }
  if (typeof step !== 'string' || step === '' || /\s/.test(step)) {
    throw new TypeError('step must be a non-empty string without whitespace');
  }
  if (typeof result !== 'string') throw new TypeError('result must be a string');
  if (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd < 0) {
    throw new TypeError('costUsd must be a finite number >= 0');
  }
  const time = new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const text = result.replace(/[\r\n\t]+/g, ' ').trim();
  return [time, issue === null ? '-' : `#${issue}`, step, text, `$${costUsd.toFixed(4)}`].join('  ');
}

/**
 * Appends one line (formatLogLine(...) + '\n') to `<runsDir>/<nightId>.log`, creating runsDir
 * (recursively) if missing. Never rewrites or removes earlier lines.
 * @param {object} input
 * @param {string} input.runsDir     Folder for night logs. Required non-empty string.
 * @param {string} input.nightId     isNightId: matches /^[A-Za-z0-9][A-Za-z0-9._-]*$/, is at most 64 characters and
 *   follows git's branch-name rules (no '..', no trailing '.' or '.lock')
 *   (so no slashes, no path traversal).
 * @param {number|null} input.issue  As formatLogLine.
 * @param {string} input.step        As formatLogLine.
 * @param {string} input.result      As formatLogLine.
 * @param {number} [input.costUsd=0] As formatLogLine.
 * @param {() => number} [input.now=Date.now] Returns epoch ms; used as `at`.
 * @returns {Promise<{ file: string, line: string }>} file = path.join(runsDir, nightId + '.log'); line = the line written, without the newline.
 * @throws {TypeError} (rejects, and writes nothing) for an invalid runsDir or nightId, or any formatLogLine error.
 * @example await appendLog({ runsDir, nightId: 'night-2026-12-19', issue: 929, step: 'run_repro', result: 'passed', now: () => 0 })
 *   // → { file: path.join(runsDir, 'night-2026-12-19.log'), line: '1970-01-01T00:00:00Z  #929  run_repro  passed  $0.0000' }
 *   // A second call appends a second line; the file then has exactly two lines, each ending in '\n'.
 */
export async function appendLog(input) {
  const { runsDir, nightId, issue, step, result, costUsd = 0, now = Date.now } = input ?? {};
  if (typeof runsDir !== 'string' || runsDir === '') throw new TypeError('runsDir must be a non-empty string');
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  const line = formatLogLine({ at: now(), issue, step, result, costUsd });
  const file = path.join(runsDir, `${nightId}.log`);
  await mkdir(runsDir, { recursive: true });
  await appendFile(file, `${line}\n`, 'utf8');
  return { file, line };
}
