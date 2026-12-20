import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** The verdicts the answer key and the ledger use, plus 'none' for an issue the night gave no verdict. */
export const SCORE_CLASSES = Object.freeze(['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce', 'none']);

const isPositiveInt = (v) => Number.isSafeInteger(v) && v > 0;

function parseArray(text, name) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`${name} is not valid JSON: ${error.message}`, { cause: error });
  }
  if (!Array.isArray(data)) throw new TypeError(`${name} must be an array`);
  return data;
}

/**
 * Reads ONLY the issue numbers of an answer-key file (eval/holdout.json's text), so `npm run night -- --backlog` can
 * run the holdout issues without any verdict leaving the scorer. Pure.
 * @param {string} text
 * @returns {number[]} Issue numbers in file order, duplicates removed.
 * @throws {TypeError} when text is not a JSON array or an entry has no positive-integer `issue`.
 * @example readKeyIssues('[{"issue":1272,"verdict":"already_fixed"},{"issue":933}]')  // → [1272, 933]
 */
export function readKeyIssues(text) {
  const numbers = parseArray(text, 'answer key').map((entry, index) => {
    if (!isPositiveInt(entry?.issue)) throw new TypeError(`answer key entry ${index} has no positive-integer issue`);
    return entry.issue;
  });
  return [...new Set(numbers)];
}

/**
 * Reads an answer key's verdicts: for each entry only issue, verdict, fixed_in and duplicate_of. Pure.
 * @param {string} text  eval/dev.json's or eval/holdout.json's text: an array of { issue, verdict, fixed_in?,
 *   duplicate_of?, ... }.
 * @returns {Array<{ issue: number, verdict: string, fixedIn: string|null, duplicateOf: number|null }>}
 * @throws {TypeError} not a JSON array; an entry without a positive-integer issue, or whose verdict is not one of
 *   still_broken, already_fixed, duplicate, could_not_reproduce; a repeated issue.
 * @example readKey('[{"issue":929,"verdict":"still_broken","notes":"x"}]')  // → [{ issue: 929, verdict: 'still_broken', fixedIn: null, duplicateOf: null }]
 */
export function readKey(text) {
  const seen = new Set();
  return parseArray(text, 'answer key').map((entry, index) => {
    if (!isPositiveInt(entry?.issue)) throw new TypeError(`answer key entry ${index} has no positive-integer issue`);
    if (!SCORE_CLASSES.slice(0, 4).includes(entry.verdict)) throw new TypeError(`answer key entry ${index} has an unknown verdict`);
    if (seen.has(entry.issue)) throw new TypeError(`answer key repeats issue ${entry.issue}`);
    seen.add(entry.issue);
    return {
      issue: entry.issue, verdict: entry.verdict,
      fixedIn: typeof entry.fixed_in === 'string' && entry.fixed_in !== '' ? entry.fixed_in : null,
      duplicateOf: isPositiveInt(entry.duplicate_of) ? entry.duplicate_of : null,
    };
  });
}

/**
 * Scores a night's verdicts against one answer key. Pure.
 * Every key issue is scored: its night verdict is the ledger record's verdict, or 'none' when the record is missing or
 * has verdict null. correct: the verdicts are equal. fixVersion: for key entries with fixedIn whose night verdict is
 * already_fixed, how many name the same fix version (record.versions.fix).
 * @param {object} input
 * @param {Array<{ issue: number, verdict: string|null, versions?: { fix?: string|null } }>} input.records  Ledger records.
 * @param {ReturnType<typeof readKey>} input.key
 * @returns {{ scored: number, correct: number, accuracy: number|null, unanswered: number,
 *   confusion: Record<string, Record<string, number>>, fixVersion: { checked: number, matched: number },
 *   issues: Array<{ issue: number, expected: string, actual: string, correct: boolean }> }}
 *   accuracy = correct / scored rounded to 4 decimals (null when scored is 0). unanswered: actual 'none'.
 *   confusion[expected][actual]: counts, with every SCORE_CLASSES row (the four key verdicts) and column (all five)
 *   present, zeros included. issues: in key order.
 * @throws {TypeError} when records or key is not an array.
 * @example scoreVerdicts({ records: [{ issue: 929, verdict: 'still_broken' }], key: [{ issue: 929, verdict: 'still_broken', fixedIn: null, duplicateOf: null }, { issue: 933, verdict: 'already_fixed', fixedIn: '1.10.5', duplicateOf: null }] })
 *   // → { scored: 2, correct: 1, accuracy: 0.5, unanswered: 1, confusion: { still_broken: { still_broken: 1, ... }, already_fixed: { none: 1, ... }, ... }, fixVersion: { checked: 0, matched: 0 }, issues: [...] }
 */
export function scoreVerdicts(input) {
  const { records, key } = input ?? {};
  if (!Array.isArray(records) || !Array.isArray(key)) throw new TypeError('records and key must be arrays');
  const byIssue = new Map(records.filter((r) => r && isPositiveInt(r.issue)).map((r) => [r.issue, r]));
  const confusion = Object.fromEntries(SCORE_CLASSES.slice(0, 4).map((row) => [row, Object.fromEntries(SCORE_CLASSES.map((c) => [c, 0]))]));
  const fixVersion = { checked: 0, matched: 0 };
  const issues = key.map((entry) => {
    const record = byIssue.get(entry.issue);
    const actual = SCORE_CLASSES.slice(0, 4).includes(record?.verdict) ? record.verdict : 'none';
    confusion[entry.verdict][actual] += 1;
    if (entry.fixedIn && actual === 'already_fixed') {
      fixVersion.checked += 1;
      if (record.versions?.fix === entry.fixedIn) fixVersion.matched += 1;
    }
    return { issue: entry.issue, expected: entry.verdict, actual, correct: actual === entry.verdict };
  });
  const correct = issues.filter((i) => i.correct).length;
  return {
    scored: issues.length, correct, accuracy: issues.length === 0 ? null : Math.round((correct / issues.length) * 10_000) / 10_000,
    unanswered: issues.filter((i) => i.actual === 'none').length, confusion, fixVersion, issues,
  };
}

/**
 * The night's accuracy, dev and holdout kept apart. The ONLY code that loads eval/holdout.json, and only when
 * `holdout` is true, which the report sets only for a finished night (its log has a 'night_stop' line).
 * @param {object} input
 * @param {string} input.root  Absolute project root (reads <root>/eval/dev.json and, with holdout, <root>/eval/holdout.json).
 * @param {object[]} input.records  Ledger records (see scoreVerdicts).
 * @param {string|null} [input.nightId=null]  When given, only records whose nightId equals it are scored (a record
 *   another night wrote, or one without a nightId, counts as missing: 'none'). null scores every record.
 * @param {boolean} [input.holdout=false]
 * @param {(file: string) => Promise<string>} [input.readText]  Default: fs readFile as UTF-8.
 * @returns {Promise<{ dev: ReturnType<typeof scoreVerdicts>, holdout: ReturnType<typeof scoreVerdicts>|null }>}
 *   holdout null unless asked for.
 * @throws {TypeError} root not absolute, records not an array, nightId neither null nor a non-empty string; readKey's
 *   errors. A key file that can't be read rejects.
 * @example await scoreNight({ root, records })  // → { dev: { scored: 15, correct: 11, accuracy: 0.7333, ... }, holdout: null }
 * @example await scoreNight({ root, records, nightId: 'night-2026-12-21' })  // records of other nights count as 'none'
 */
export async function scoreNight(input) {
  const { root, nightId = null, holdout = false, readText = (file) => readFile(file, 'utf8') } = input ?? {};
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('root must be an absolute path');
  if (!Array.isArray(input?.records)) throw new TypeError('records must be an array');
  if (nightId !== null && (typeof nightId !== 'string' || nightId === '')) throw new TypeError('nightId must be null or a non-empty string');
  const records = nightId === null ? input.records : input.records.filter((r) => r?.nightId === nightId);
  const dev = scoreVerdicts({ records, key: readKey(await readText(path.join(root, 'eval', 'dev.json'))) });
  const held = holdout ? scoreVerdicts({ records, key: readKey(await readText(path.join(root, 'eval', 'holdout.json'))) }) : null;
  return { dev, holdout: held };
}

/**
 * The issue numbers of the holdout key, for the backlog's run order only (no verdict is read into the night).
 * @param {{ root: string, readText?: (file: string) => Promise<string> }} input
 * @returns {Promise<number[]>} readKeyIssues of <root>/eval/holdout.json.
 * @throws {TypeError} root not absolute; readKeyIssues's errors. A missing file rejects.
 */
export async function holdoutIssues(input) {
  const { root, readText = (file) => readFile(file, 'utf8') } = input ?? {};
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('root must be an absolute path');
  return readKeyIssues(await readText(path.join(root, 'eval', 'holdout.json')));
}
