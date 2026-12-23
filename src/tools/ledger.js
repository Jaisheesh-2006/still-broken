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

/** The ledger folder of records made by hand (`npm run record`), next to the nights' folders. */
export const MANUAL_LEDGER = 'manual';

const isIsoTime = (v) => isString(v) && !Number.isNaN(Date.parse(v)) && new Date(Date.parse(v)).toISOString() === v;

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
  sameFixAs: [() => null, (v) => v === null || isPositiveInt(v), 'a positive integer or null'],
  recheckOf: [() => null, (v) => v === null || isNightId(v), 'a night id or null'],
  decidedAt: [() => null, (v) => v === null || isIsoTime(v), 'an ISO time or null'],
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
 * The folder of one night's records: `<ledgerRoot>/<nightId>`. Each night has its own folder, so a later night never
 * overwrites an earlier night's records; inside it there is one file per issue, `<issue>.json`. Pure.
 * writeRecord, readRecord, updateRecord and listRecords take this folder as their `dir`.
 * @param {string} ledgerRoot  The ledger's root, `<project>/runs/ledger` (non-empty).
 * @param {string} nightId  A night id (log.js's isNightId), or MANUAL_LEDGER ('manual') for records made by hand.
 * @returns {string} path.join(ledgerRoot, nightId).
 * @throws {TypeError} ledgerRoot not a non-empty string; an invalid nightId ('invalid nightId: <value>').
 * @example nightLedgerDir('C:\\repo\\runs\\ledger', 'night-2026-12-21')  // → 'C:\\repo\\runs\\ledger\\night-2026-12-21'
 */
export function nightLedgerDir(ledgerRoot, nightId) {
  checkDir(ledgerRoot);
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  return path.join(ledgerRoot, nightId);
}

/**
 * Writes the record for one issue, replacing any earlier record for that issue.
 * Missing optional fields get defaults: title '', verdict null, reason '', proofFile null, tz null,
 * versions { reported: null, latest: null, fix: null } (missing sub-keys become null), runs [],
 * commit null, failingLine null, duplicateOf null, gate null, costUsd 0, nightId null, sameFixAs null, recheckOf null. updatedAt = new Date(now()).toISOString();
 * any updatedAt passed in is replaced.
 * decidedAt (when the issue was checked; newestRecord orders by it) = record.decidedAt when set, else the updatedAt
 * passed in when it is an ISO time (so rewriting a stored record from before decidedAt keeps its age), else the new updatedAt. So a morning pass
 * that adds a field to an old night's record never makes that record look newer than a later night's.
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
 *   sameFixAs: positive integer|null (an older issue the same commit fixed; the verdict stays already_fixed),
 *   recheckOf: string|null (the earlier night that could not reproduce the issue, when this night rechecked it with that
 *     night's lesson; a night id),
 *   decidedAt: ISO string (see above), updatedAt: ISO string, always set by the ledger }
 *
 * @param {{ dir: string, record: object, now?: () => number }} input  now defaults to Date.now.
 * @returns {Promise<object>} the record as stored (with defaults and updatedAt); equal to what readRecord then returns.
 * @throws {TypeError} (rejects, writes nothing) when record is not an object; issue is not a positive integer;
 *   verdict is not in VERDICTS and not null (e.g. 'retry', 'fixed'); any field has the wrong type
 *   (e.g. title 5, costUsd -1, versions.reported 1, runs not an array, duplicateOf 0, failingLine 'index.js' or
 *   'index.js:0', nightId '' or 'a/b', decidedAt 'yesterday');
 *   an unknown top-level key or versions key is present (e.g. 'verdcit');
 *   or the record is not plain JSON (a Date, a function, NaN, or undefined anywhere inside runs or gate).
 * @example await writeRecord({ dir, record: { issue: 929, verdict: 'still_broken' }, now: () => 0 })
 *   // → { issue: 929, title: '', verdict: 'still_broken', reason: '', proofFile: null, tz: null,
 *   //     versions: { reported: null, latest: null, fix: null }, runs: [], commit: null, failingLine: null, duplicateOf: null,
 *   //     gate: null, costUsd: 0, nightId: null, sameFixAs: null, recheckOf: null, decidedAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:00.000Z' }
 * @example await writeRecord({ dir, record: { issue: 929, updatedAt: '1970-01-01T00:00:00.000Z' }, now: () => 1000 })
 *   // → { issue: 929, ..., decidedAt: '1970-01-01T00:00:00.000Z', updatedAt: '1970-01-01T00:00:01.000Z' }
 * @example await writeRecord({ dir, record: { issue: 929, verdict: 'still_broken', nightId: 'night-2026-12-21' } })
 *   // → { issue: 929, ..., nightId: 'night-2026-12-21', ... }
 * @example await writeRecord({ dir, record: { issue: 933, failingLine: 'src/index.js:120' } })
 *   // → { issue: 933, ..., failingLine: 'src/index.js:120', ... }
 */
export async function writeRecord(input) {
  const { dir, record, now = Date.now } = input ?? {};
  checkDir(dir);
  const updatedAt = new Date(now()).toISOString();
  const decidedAt = record?.decidedAt ?? (isIsoTime(record?.updatedAt) ? record.updatedAt : updatedAt);
  const stored = { ...normalise(isPlainObject(record) ? { ...record, decidedAt } : record), updatedAt };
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
 * decidedAt keeps the existing record's (its updatedAt when it has none), unless patch sets it.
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

/** The night folders of a ledger root, by name; [] when the root doesn't exist. */
async function ledgerFolders(ledgerRoot) {
  let entries;
  try {
    entries = await readdir(ledgerRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries.filter((e) => e.isDirectory() && isNightId(e.name)).map((e) => e.name).sort();
}

/** When a record was decided: decidedAt, or updatedAt for a record from before decidedAt; 0 when neither is a time. */
function decidedTime(record) {
  return Date.parse(record?.decidedAt ?? record?.updatedAt) || 0;
}

function checkVerdictFilter(verdict) {
  if (verdict !== null && !VERDICTS.includes(verdict)) throw new TypeError(`verdict must be one of ${VERDICTS.join(', ')} or null`);
}

/**
 * The newest record of one issue from any night (the folders of `ledgerRoot`, 'manual' included): the one with the
 * latest decidedAt (updatedAt for a record without decidedAt). On equal times the later folder name wins, compared as
 * plain strings. Files directly under ledgerRoot are ignored (split_ledger moves them into folders).
 * @param {{ ledgerRoot: string, issue: number, verdict?: string|null }} input  verdict: when set, only records with that
 *   verdict count (so the newest 'still_broken' record is found even when a later night has another verdict); default
 *   null, every record.
 * @returns {Promise<object|null>} the record as stored, or null when no night has one.
 * @throws {TypeError} ledgerRoot not a non-empty string; issue not a positive integer; verdict not in VERDICTS and not
 *   null. Rejects with an Error when a record file is not valid JSON.
 * @example await newestRecord({ ledgerRoot, issue: 2382 })  // night 1 says still_broken, a later trial could_not_reproduce → the trial's record
 * @example await newestRecord({ ledgerRoot, issue: 2382, verdict: 'still_broken' })  // → night 1's record
 */
export async function newestRecord(input) {
  const { ledgerRoot, issue, verdict = null } = input ?? {};
  checkDir(ledgerRoot);
  checkIssue(issue);
  checkVerdictFilter(verdict);
  let newest = null;
  for (const folder of await ledgerFolders(ledgerRoot)) {
    const record = await readRecord({ dir: path.join(ledgerRoot, folder), issue });
    if (!record || (verdict !== null && record.verdict !== verdict)) continue;
    if (newest === null || decidedTime(record) >= decidedTime(newest)) newest = record;
  }
  return newest;
}

/**
 * Why the Sceptic thinks a confirmed bug's report is itself mistaken: the behaviour the issue expects is wrong. Pure. The Fixer
 * skips such an issue, and the morning report lists it for a human; the verdict stays still_broken.
 * @param {object|null|undefined} record  A ledger record.
 * @returns {string|null}  The Sceptic's reason (trimmed; 'no reason recorded' when it is blank or not a string) when the record's
 *   verdict is 'still_broken' and its deciding attempt, the last of its runs with kind 'attempt', has sceptic.mistakenReport
 *   exactly true. Else null: another verdict, no attempt, no Sceptic answer, or a record from before the flag existed.
 * @example mistakenReportReason({ issue: 878, verdict: 'still_broken', runs: [{ kind: 'attempt', attempt: 1, sceptic: { skipped: false, mistakenReport: true, veto: false, reason: 'true is the correct result.' } }] })
 *   // → 'true is the correct result.'
 * @example mistakenReportReason({ issue: 596, verdict: 'still_broken', runs: [{ kind: 'attempt', attempt: 1, sceptic: { skipped: false, veto: false, reason: 'Faithful.' } }] })  // → null
 */
export function mistakenReportReason(record) {
  if (record?.verdict !== 'still_broken' || !Array.isArray(record.runs)) return null;
  const sceptic = record.runs.findLast((run) => run?.kind === 'attempt')?.sceptic;
  if (sceptic?.mistakenReport !== true) return null;
  return (isString(sceptic.reason) && sceptic.reason.trim()) || 'no reason recorded';
}

/** The gate.fix outcomes of a fix PR that waits for a human. */
const WAITING_FIX = new Set(['opened', 'updated']);

/**
 * The fix PR of one issue that another night's Fixer opened and that waits for a human, so no night opens a second one and
 * every night's report can list it. Read from the ledger only: whether a human has closed or merged the PR since is not
 * checked.
 * @param {{ ledgerRoot: string, issue: number, exceptNight: string }} input  exceptNight: the night that asks; its own folder
 *   is not read. Every other folder counts, trials and 'manual' included.
 * @returns {Promise<{ nightId: string, number: number, url: string|null, outcome: 'opened'|'updated' }|null>}  From a record
 *   (whatever its verdict) whose gate.fix.outcome is 'opened' or 'updated' and whose gate.fix.pr.number is a positive integer:
 *   nightId = the folder's name, number and url = gate.fix.pr's (url null when it is not a string). With several, the record
 *   newestRecord would pick (latest decidedAt, else updatedAt; on equal times the later folder name). null when there is none.
 * @throws {TypeError} ledgerRoot not a non-empty string; issue not a positive integer; an invalid exceptNight ('invalid
 *   nightId: <value>'). Rejects with an Error when a record file is not valid JSON.
 * @example await waitingFixPr({ ledgerRoot, issue: 596, exceptNight: 'night-2026-12-21' })
 *   // → { nightId: 'night-2026-12-20', number: 130, url: 'https://github.com/.../pull/130', outcome: 'opened' }
 * @example await waitingFixPr({ ledgerRoot, issue: 596, exceptNight: 'night-2026-12-20' })  // only night 1 has a fix PR → null
 */
export async function waitingFixPr(input) {
  const { ledgerRoot, issue, exceptNight } = input ?? {};
  checkDir(ledgerRoot);
  checkIssue(issue);
  if (!isNightId(exceptNight)) throw new TypeError(`invalid nightId: ${exceptNight}`);
  let newest = null;
  for (const folder of (await ledgerFolders(ledgerRoot)).filter((name) => name !== exceptNight)) {
    const record = await readRecord({ dir: path.join(ledgerRoot, folder), issue });
    const fix = record?.gate?.fix;
    if (!WAITING_FIX.has(fix?.outcome) || !isPositiveInt(fix.pr?.number)) continue;
    const at = decidedTime(record);
    if (newest !== null && at < newest.at) continue;
    newest = { at, found: { nightId: folder, number: fix.pr.number, url: isString(fix.pr.url) ? fix.pr.url : null, outcome: fix.outcome } };
  }
  return newest?.found ?? null;
}

/**
 * newestRecord for every issue any night has a record of.
 * @param {{ ledgerRoot: string, verdict?: string|null }} input  As newestRecord's.
 * @returns {Promise<object[]>} One record per issue, sorted by issue ascending; [] when ledgerRoot doesn't exist or no
 *   record matches.
 * @throws {TypeError} as newestRecord. Rejects with an Error when a record file is not valid JSON.
 * @example await newestRecords({ ledgerRoot, verdict: 'still_broken' })  // → [{ issue: 596, ... }, { issue: 1237, ... }]
 */
export async function newestRecords(input) {
  const { ledgerRoot, verdict = null } = input ?? {};
  checkDir(ledgerRoot);
  checkVerdictFilter(verdict);
  const newest = new Map();
  for (const folder of await ledgerFolders(ledgerRoot)) {
    for (const record of await listRecords({ dir: path.join(ledgerRoot, folder) })) {
      if (verdict !== null && record.verdict !== verdict) continue;
      const held = newest.get(record.issue);
      if (!held || decidedTime(record) >= decidedTime(held)) newest.set(record.issue, record);
    }
  }
  return [...newest.values()].sort((a, b) => a.issue - b.issue);
}
