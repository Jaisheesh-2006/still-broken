import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isNightId } from './log.js';
import { renameWithRetry } from './rename_retry.js';

/** The final verdicts a record may hold (a frozen array). */
export const VERDICTS = Object.freeze(['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce']);

const VERSION_KEYS = ['reported', 'latest', 'fix'];

const isString = (v) => typeof v === 'string';
const isNullableString = (v) => v === null || isString(v);
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** 'file:line' with a positive line number, e.g. 'src/plugin/utc/index.js:42' (the form group_duplicates reads). */
const FAILING_LINE = /^.+:[1-9]\d*$/;

/** Field name → [default value factory, validator, description]. */
const FIELDS = {
  title: [() => '', isString, 'a string'],
  verdict: [() => null, (v) => v === null || VERDICTS.includes(v), `one of ${VERDICTS.join(', ')} or null`],
  reason: [() => '', isString, 'a string'],
  proofFile: [() => null, isNullableString, 'a string or null'],
  tz: [() => null, isNullableString, 'a string or null'],
  versions: [() => ({}), isPlainObject, 'an object'],
  runs: [() => [], (v) => Array.isArray(v) && v.every(isPlainObject), 'an array of objects'],
  commit: [() => null, isNullableString, 'a string or null'],
  failingLine: [() => null, (v) => v === null || (isString(v) && FAILING_LINE.test(v)), "'file:line' (line a positive integer) or null"],
  duplicateOf: [() => null, (v) => v === null || isPositiveInt(v), 'a positive integer or null'],
  gate: [() => null, (v) => v === null || isPlainObject(v), 'an object or null'],
  nightId: [() => null, (v) => v === null || isNightId(v), 'a night id or null'],
  costUsd: [() => 0, (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0, 'a finite number >= 0'],
};

function checkIssue(issue) {
  if (!isPositiveInt(issue)) throw new TypeError(`issue must be a positive integer, got ${issue}`);
}

function checkDir(dir) {
  if (!isString(dir) || dir === '') throw new TypeError('dir must be a non-empty string');
}

/** Validates a record, fills defaults and returns a new plain-JSON record (updatedAt not yet set). */
function normalise(record) {
  if (!isPlainObject(record)) throw new TypeError('record must be an object');
  checkIssue(record.issue);
  for (const key of Object.keys(record)) {
    if (key !== 'issue' && key !== 'updatedAt' && !(key in FIELDS)) throw new TypeError(`unknown record field: ${key}`);
  }
  const out = { issue: record.issue };
  for (const [key, [makeDefault, valid, description]] of Object.entries(FIELDS)) {
    const value = record[key] === undefined ? makeDefault() : record[key];
    if (!valid(value)) throw new TypeError(`record.${key} must be ${description}`);
    out[key] = value;
  }
  for (const key of Object.keys(out.versions)) {
    if (!VERSION_KEYS.includes(key)) throw new TypeError(`unknown versions field: ${key}`);
  }
  const versions = {};
  for (const key of VERSION_KEYS) {
    const value = out.versions[key] === undefined ? null : out.versions[key];
    if (!isNullableString(value)) throw new TypeError(`record.versions.${key} must be a string or null`);
    versions[key] = value;
  }
  out.versions = versions;
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(out));
  } catch (error) {
    throw new TypeError(`record is not plain JSON: ${error.message}`, { cause: error });
  }
  if (!isDeepStrictEqual(copy, out)) throw new TypeError('record is not plain JSON');
  return copy;
}

function recordPath(dir, issue) {
  return path.join(dir, `${issue}.json`);
}

/**
 * Writes the record for one issue, replacing any earlier record for that issue.
 * Missing optional fields get defaults: title '', verdict null, reason '', proofFile null, tz null,
 * versions { reported: null, latest: null, fix: null } (missing sub-keys become null), runs [],
 * commit null, failingLine null, duplicateOf null, gate null, costUsd 0, nightId null. updatedAt = new Date(now()).toISOString();
 * any updatedAt passed in is replaced.
 * Writes `<dir>/<issue>.json` (creating dir) atomically: a crash never leaves a partly written file. The final rename
 * is retried while Windows briefly refuses it (rename_retry.js's renameWithRetry: EPERM, EACCES, EBUSY, about 3 s).
 * Only `<issue>.json` remains afterwards (no temp files left in dir).
 *
 * A record is plain JSON:
 * { issue: positive integer,
 *   title: string, verdict: one of VERDICTS or null (not decided yet), reason: string,
 *   proofFile: string|null, tz: string|null,
 *   versions: { reported: string|null, latest: string|null, fix: string|null },
 *   runs: array of plain JSON objects, commit: string|null (the fixing commit, when found),
 *   failingLine: string|null ('file:line' in dayjs where the reproducing test fails, line a positive integer, e.g.
 *     'src/plugin/utc/index.js:42'; group_duplicates groups records by it), duplicateOf: positive integer|null,
 *   gate: plain JSON object|null, costUsd: finite number >= 0,
 *   nightId: string|null (the night that wrote the record: 1 to 64 ASCII letters, digits, '.', '_', '-', starting
 *     with a letter or digit, as log.js's isNightId; the report scores only records of the night it reports),
 *   updatedAt: ISO string, always set by the ledger }
 *
 * @param {{ dir: string, record: object, now?: () => number }} input  now defaults to Date.now.
 * @returns {Promise<object>} the record as stored (with defaults and updatedAt); equal to what readRecord then returns.
 * @throws {TypeError} (rejects, writes nothing) when record is not an object; issue is not a positive integer;
 *   verdict is not in VERDICTS and not null (e.g. 'retry', 'fixed'); any field has the wrong type
 *   (e.g. title 5, costUsd -1, versions.reported 1, runs not an array, duplicateOf 0, failingLine 'index.js' or
 *   'index.js:0', nightId '' or 'a/b');
 *   an unknown top-level key or versions key is present (e.g. 'verdcit');
 *   or the record is not plain JSON (a Date, a function, NaN, or undefined anywhere inside runs or gate).
 * @example await writeRecord({ dir, record: { issue: 929, verdict: 'still_broken' }, now: () => 0 })
 *   // → { issue: 929, title: '', verdict: 'still_broken', reason: '', proofFile: null, tz: null,
 *   //     versions: { reported: null, latest: null, fix: null }, runs: [], commit: null, failingLine: null, duplicateOf: null,
 *   //     gate: null, costUsd: 0, nightId: null, updatedAt: '1970-01-01T00:00:00.000Z' }
 * @example await writeRecord({ dir, record: { issue: 929, verdict: 'still_broken', nightId: 'night-2026-12-21' } })
 *   // → { issue: 929, ..., nightId: 'night-2026-12-21', ... }
 * @example await writeRecord({ dir, record: { issue: 933, failingLine: 'src/index.js:120' } })
 *   // → { issue: 933, ..., failingLine: 'src/index.js:120', ... }
 */
export async function writeRecord(input) {
  const { dir, record, now = Date.now } = input ?? {};
  checkDir(dir);
  const stored = { ...normalise(record), updatedAt: new Date(now()).toISOString() };
  await mkdir(dir, { recursive: true });
  const target = recordPath(dir, stored.issue);
  const temp = `${target}.${process.pid}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
    await renameWithRetry(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  return stored;
}

/**
 * @param {{ dir: string, issue: number }} input
 * @returns {Promise<object|null>} the stored record, or null when there is none (also when dir doesn't exist).
 * @throws {TypeError} for an issue that isn't a positive integer. Rejects with an Error if the file is not valid JSON.
 */
export async function readRecord(input) {
  const { dir, issue } = input ?? {};
  checkDir(dir);
  checkIssue(issue);
  let text;
  try {
    text = await readFile(recordPath(dir, issue), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`ledger record ${issue} is not valid JSON: ${error.message}`, { cause: error });
  }
}

/**
 * Shallow-merges patch over the existing record (or over { issue } when none exists) and writes it
 * as writeRecord does; `versions` is merged one level deep (patching versions.fix keeps reported and latest).
 * @param {{ dir: string, issue: number, patch: object, now?: () => number }} input
 * @returns {Promise<object>} the stored record.
 * @throws {TypeError} as writeRecord, and when patch.issue is present and differs from issue.
 * @example await updateRecord({ dir, issue: 929, patch: { versions: { fix: '1.10.5' } }, now: () => 1000 })
 */
export async function updateRecord(input) {
  const { dir, issue, patch, now = Date.now } = input ?? {};
  checkDir(dir);
  checkIssue(issue);
  if (!isPlainObject(patch)) throw new TypeError('patch must be an object');
  if (patch.issue !== undefined && patch.issue !== issue) throw new TypeError('patch.issue differs from issue');
  const existing = (await readRecord({ dir, issue })) ?? { issue };
  const merged = { ...existing, ...patch, issue };
  if (isPlainObject(existing.versions) && isPlainObject(patch.versions)) {
    merged.versions = { ...existing.versions, ...patch.versions };
  }
  return writeRecord({ dir, record: merged, now });
}

/**
 * @param {{ dir: string }} input
 * @returns {Promise<object[]>} every record, sorted by issue ascending (numerically: 99 before 100).
 *   Files whose name is not `<digits>.json` are ignored. [] when dir doesn't exist.
 */
export async function listRecords(input) {
  const { dir } = input ?? {};
  checkDir(dir);
  let names;
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const issues = names
    .map((name) => /^(\d+)\.json$/.exec(name))
    .filter((match) => match && Number(match[1]) > 0)
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b);
  const records = [];
  for (const issue of issues) records.push(await readRecord({ dir, issue }));
  return records;
}
