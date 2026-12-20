import { createHash } from 'node:crypto';

const LOG_LINE = /^\S+ {2}(#[1-9]\d*|-) {2}(\S+) {2}.* {2}\$\d+\.\d{4}$/;

/**
 * sha256 of the UTF-8 text, lower-case hex: what an audit entry's authorization.fingerprint holds for its log line.
 * The project's one hashing rule for log lines (audit_chain writes with it, verify-log checks with it). Pure.
 * @param {string} text
 * @returns {string} 64 lower-case hex characters.
 * @example sha256('') // → 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
 */
export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Splits a night log's text into its lines as appendLog wrote them. Pure.
 * Split on '\n'; the empty piece after the final '\n' is not a line; then one trailing '\r' is dropped from each line
 * (formatLogLine never writes '\r', so a CRLF copy of the log, e.g. a Windows checkout with core.autocrlf, reads the
 * same as the original). Nothing else is trimmed: a second '\r', a '\r' inside a line, or a space still counts.
 * @param {string} text
 * @returns {string[]}
 * @throws {TypeError} when text is not a string.
 * @example logLines('a\nb\n')      // → ['a', 'b']
 * @example logLines('a\r\nb\r\n')  // → ['a', 'b']
 * @example logLines('a\r\r\n')     // → ['a\r']
 */
export function logLines(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/**
 * The fingerprints of an audit chain's entries, in the file's (append) order. Pure.
 * @param {string} text  The text of the chain's audit.json: `{ "version": 1, "entries": [...] }` or a bare array.
 * @returns {Array<string|null>}  Each entry's authorization.fingerprint, null when an entry has none.
 * @throws {SyntaxError} when text is not valid JSON. A JSON value with no entries array gives [].
 * @example chainFingerprints('{"version":1,"entries":[{"authorization":{"fingerprint":"ab"}}]}') // → ['ab']
 */
export function chainFingerprints(text) {
  const raw = JSON.parse(text);
  const entries = Array.isArray(raw) ? raw : raw?.entries;
  return (Array.isArray(entries) ? entries : []).map((entry) => entry?.authorization?.fingerprint ?? null);
}

/**
 * Compares log lines (logLines) with chain fingerprints (chainFingerprints). Pure. Line i (1-based) must hash to
 * fingerprint i-1 and the counts must be equal. The first problem found wins: 'line_mismatch' (lines compared up to
 * the shorter count), else 'extra_line' (line = entries + 1), else 'missing_line' (line = lines + 1).
 * @param {string[]} lines
 * @param {Array<string|null>} fingerprints
 * @returns {null|{ line: number, reason: 'line_mismatch'|'extra_line'|'missing_line' }}  null when they match.
 * @throws {TypeError} when either is not an array.
 * @example compareLog(['a'], [sha256('a')])       // → null
 * @example compareLog(['a', 'b'], [sha256('a')])  // → { line: 2, reason: 'extra_line' }
 */
export function compareLog(lines, fingerprints) {
  if (!Array.isArray(lines) || !Array.isArray(fingerprints)) throw new TypeError('lines and fingerprints must be arrays');
  const shared = Math.min(lines.length, fingerprints.length);
  for (let i = 0; i < shared; i += 1) {
    if (sha256(lines[i]) !== fingerprints[i]) return { line: i + 1, reason: 'line_mismatch' };
  }
  if (lines.length > fingerprints.length) return { line: shared + 1, reason: 'extra_line' };
  if (lines.length < fingerprints.length) return { line: shared + 1, reason: 'missing_line' };
  return null;
}

/**
 * Reads the issue and step back from a line formatLogLine wrote (`<time>  <#n or ->  <step>  <result>  $<cost>`). Pure.
 * @param {string} line
 * @returns {null|{ issue: number|null, step: string }}  null when the line is not in that format.
 * @example parseLogLine('2026-12-20T01:02:03Z  #929  judge  still_broken  $0.0000') // → { issue: 929, step: 'judge' }
 * @example parseLogLine('1970-01-01T00:00:00Z  -  night_start    $0.0000')          // → { issue: null, step: 'night_start' }
 * @example parseLogLine('hand-written text') // → null
 */
export function parseLogLine(line) {
  if (typeof line !== 'string') return null;
  const match = LOG_LINE.exec(line);
  if (!match) return null;
  const [, issueText, step] = match;
  const issue = issueText === '-' ? null : Number(issueText.slice(1));
  if (issue !== null && !Number.isSafeInteger(issue)) return null;
  return { issue, step };
}

/**
 * Decides how a night that is starting again squares its log with its audit chain (a kill between appendLog and
 * chain.append leaves one log line with no entry). Pure: it only plans; the caller appends and logs.
 *   - log and chain match → { action: 'none' }.
 *   - exactly one more line than entries, the first <entries> lines match, and the last line parses (parseLogLine)
 *     → { action: 'recover', line, issue, step }: append { line, issue, step } to the chain (its fingerprint is
 *     sha256(line)), then log 'recovered 1 log line written before the crash'.
 *   - anything else → { action: 'differ' }: change nothing, log 'log and chain differ: <lines> lines, <entries> entries'.
 * Every result also carries lines (the log's line count) and entries (the chain's length).
 * @param {object} input
 * @param {string} input.logText    The log's text ('' when it doesn't exist yet).
 * @param {Array<string|null>} input.fingerprints  chainFingerprints of the chain's audit.json ([] when it has none).
 * @returns {{ action: 'none'|'differ', lines: number, entries: number }
 *   | { action: 'recover', lines: number, entries: number, line: string, issue: number|null, step: string }}
 * @throws {TypeError} as logLines and compareLog.
 * @example planLogRecovery({ logText: 'L1\nL2\n', fingerprints: [sha256('L1')] })  // L2 a formatLogLine line
 *   // → { action: 'recover', lines: 2, entries: 1, line: 'L2', issue: …, step: … }
 * @example planLogRecovery({ logText: 'L1\nL2\nL3\n', fingerprints: [sha256('L1')] })
 *   // → { action: 'differ', lines: 3, entries: 1 }
 */
export function planLogRecovery(input) {
  const { logText, fingerprints } = input ?? {};
  const lines = logLines(logText);
  const counts = { lines: lines.length, entries: Array.isArray(fingerprints) ? fingerprints.length : 0 };
  const mismatch = compareLog(lines, fingerprints);
  if (mismatch === null) return { action: 'none', ...counts };
  if (mismatch.reason === 'extra_line' && lines.length === fingerprints.length + 1) {
    const line = lines.at(-1);
    const parsed = parseLogLine(line);
    if (parsed) return { action: 'recover', ...counts, line, ...parsed };
  }
  return { action: 'differ', ...counts };
}
