import { RESULT_MARKER } from './repro_harness.js';

const SKIPPED_METHODS = new Set(['ok', 'match', 'doesNotMatch']);

/** Normalises text so the same value written slightly differently still matches. */
function normalise(text) {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/['"`\u2018\u2019\u201c\u201d]/g, '"')
    .replace(/(T\d{2}:\d{2}:\d{2})\.0{1,3}(?=Z|[+-]\d{2}:?\d{2})/g, '$1');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Collects string and number leaves of an expected value, depth-first. */
function leaves(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) leaves(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) leaves(item, out);
  } else if (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) {
    out.push(value);
  }
  return out;
}

function found(text, value) {
  if (typeof value === 'string') return text.includes(normalise(value));
  const pattern = new RegExp(`(?<![\\d.])${escapeRegExp(String(value))}(?!\\d|\\.\\d)`);
  return pattern.test(text);
}

/**
 * Checks that a reproducing test's expected values come from the issue, so a test can't "prove" a bug with numbers it
 * made up. Missing assertions and skipped tests are NOT checked here (SonarQube does that later).
 *
 * @param {object} input
 * @param {string} input.issueText  The issue's title and body (whatever text the caller passes).
 * @param {Array<{ method: string, expected: unknown }>} input.assertions  As recorded while the test ran.
 * @returns {{ ok: boolean, reasons: string[], checked: Array<{ method: string, value: string|number, found: boolean }> }}
 *   checked: one entry per string or number LEAF of each assertion's expected value, in assertion order (arrays and
 *     objects walked depth-first; object KEYS are ignored, only values count).
 *   reasons: distinct codes in this order:
 *     'expected_not_in_issue'   at least one checked value was not found in the issue text;
 *     'no_expected_from_issue'  no checked value was found (includes no assertions, or only skipped values).
 *   ok: reasons is empty.
 *
 * Skipped (never in checked): booleans, null, empty or whitespace-only strings, and every assertion whose method is
 * 'ok', 'match' or 'doesNotMatch'.
 *
 * Matching, after normalising BOTH the issue text and the value the same way:
 *   - every run of whitespace becomes one space; leading/trailing whitespace is trimmed;
 *   - the quote characters ' " ` ‘ ’ “ ” all become ";
 *   - in ISO date-times, an all-zero fraction (.0, .00, .000) between the seconds and 'Z' or an offset is dropped,
 *     so '2018-04-01T00:01:00.000Z' and '2018-04-01T00:01:00Z' match. A non-zero fraction such as '.500Z' is kept.
 *   - A STRING matches when its normalised form is a substring of the normalised text. Case-sensitive.
 *   - A NUMBER matches when String(n) occurs not preceded by a digit or '.', and not followed by a digit or by '.'
 *     plus a digit. 30 matches 'returns 30 days', 'got 30.' and '(30)', but NOT '300', '2030', '1.30' or '30.5'.
 *
 * @throws {TypeError} when issueText is not a string or assertions is not an array.
 *
 * @example checkTest({ issueText: 'strict parse of "2018-04-01 00:01:00 +0000" should be valid',
 *   assertions: [{ method: 'equal', expected: '2018-04-01 00:01:00 +0000' }, { method: 'ok', expected: true }] })
 *   // → { ok: true, reasons: [], checked: [{ method: 'equal', value: '2018-04-01 00:01:00 +0000', found: true }] }
 * @example checkTest({ issueText: 'daysInMonth() returns 1, expected 30', assertions: [{ method: 'equal', expected: 31 }] })
 *   // → { ok: false, reasons: ['expected_not_in_issue', 'no_expected_from_issue'], checked: [{ method: 'equal', value: 31, found: false }] }
 * @example checkTest({ issueText: 'x', assertions: [{ method: 'strictEqual', expected: true }] })
 *   // → { ok: false, reasons: ['no_expected_from_issue'], checked: [] }
 */
export function checkTest(input) {
  const { issueText, assertions } = input ?? {};
  if (typeof issueText !== 'string') throw new TypeError('issueText must be a string');
  if (!Array.isArray(assertions)) throw new TypeError('assertions must be an array');
  const text = normalise(issueText);
  const checked = [];
  for (const { method, expected } of assertions) {
    if (SKIPPED_METHODS.has(method)) continue;
    for (const value of leaves(expected)) checked.push({ method, value, found: found(text, value) });
  }
  const reasons = [];
  if (checked.some((entry) => !entry.found)) reasons.push('expected_not_in_issue');
  if (!checked.some((entry) => entry.found)) reasons.push('no_expected_from_issue');
  return { ok: reasons.length === 0, reasons, checked };
}

const ALLOWED_REQUIRE = /^(?:node:test|node:assert|node:assert\/strict|dayjs|dayjs\/plugin\/[A-Za-z0-9_-]+)$/;
const FORBIDDEN_IDENTIFIERS = new Set([
  'process', 'globalThis', 'global', 'eval', 'Function', 'module', 'exports', '__dirname', '__filename',
]);
/** Words after which a '/' starts a regular expression rather than a division. */
const REGEX_AFTER_WORD = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await',
]);
const ID_START = /[\p{ID_Start}$_]/u;
const ID_PART = /[\p{ID_Continue}$]/u;

/** Decodes a \uXXXX or \u{X…} escape at i, or returns null. */
function readEscape(text, i) {
  const match = /^\\u(?:([0-9a-fA-F]{4})|\{([0-9a-fA-F]{1,6})\})/.exec(text.slice(i, i + 10));
  if (!match) return null;
  const codePoint = Number.parseInt(match[1] ?? match[2], 16);
  return { text: codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : '', length: match[0].length };
}

/** Reads an identifier at i (escapes decoded), or returns null. */
function readWord(text, i) {
  let value = '';
  let j = i;
  while (j < text.length) {
    const escape = text[j] === '\\' ? readEscape(text, j) : null;
    const ch = escape ? escape.text : String.fromCodePoint(text.codePointAt(j));
    if (!(value === '' ? ID_START : ID_PART).test(ch)) break;
    value += ch;
    j += escape ? escape.length : ch.length;
  }
  return j > i ? { value, end: j } : null;
}

function startsRegex(prev) {
  if (!prev) return true;
  if (prev.type === 'punct') return prev.value !== ']';
  return prev.type === 'ident' && REGEX_AFTER_WORD.has(prev.value);
}

/** Splits proof source into tokens, skipping comments; string and template text become opaque tokens. */
class ProofLexer {
  constructor(source) {
    this.src = source;
    this.i = source.startsWith('#!') ? this.lineEnd(0) : 0;
    this.tokens = [];
    this.braces = [];
    /** Where an ambiguous '/' was met; from there every word is checked as code. */
    this.safeFrom = null;
  }

  run() {
    while (this.i < this.src.length && this.safeFrom === null) this.step();
    return this;
  }

  lineEnd(pos) {
    const end = this.src.indexOf('\n', pos);
    return end === -1 ? this.src.length : end;
  }

  atLineStart(pos) {
    return /^[ \t]*$/.test(this.src.slice(this.src.lastIndexOf('\n', pos - 1) + 1, pos));
  }

  push(type, value, extra = {}) {
    this.tokens.push({ type, value, ...extra });
  }

  step() {
    const ch = this.src[this.i];
    if (/\s/.test(ch)) this.i += 1;
    else if (!this.skipComment()) this.token(ch);
  }

  skipComment() {
    const { src, i } = this;
    if (src.startsWith('//', i) || src.startsWith('<!--', i) || (src.startsWith('-->', i) && this.atLineStart(i))) {
      this.i = this.lineEnd(i);
      return true;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      this.i = end === -1 ? src.length : end + 2;
      return true;
    }
    return false;
  }

  token(ch) {
    if (ch === "'" || ch === '"') this.string(ch);
    else if (ch === '`') this.templateStart();
    else if (ch === '{' || ch === '}') this.brace(ch);
    else if (ch === '/') this.slash();
    else if (/\d/.test(ch) || (ch === '.' && /\d/.test(this.src[this.i + 1] ?? ''))) this.number();
    else if (!this.word()) this.punct();
  }

  string(quote) {
    const { src } = this;
    let j = this.i + 1;
    let value = '';
    let backslash = false;
    while (j < src.length && src[j] !== quote && src[j] !== '\n') {
      if (src[j] === '\\') backslash = true;
      const size = src[j] === '\\' && src[j + 1] !== '\n' ? 2 : 1;
      value += src.slice(j, j + size);
      j += size;
    }
    this.push('string', value, { backslash });
    this.i = src[j] === quote ? j + 1 : j;
  }

  templateStart() {
    this.push('template');
    this.i += 1;
    this.templateBody();
  }

  /** Skips template text up to its closing backtick, or up to a '${', whose code is then lexed normally. */
  templateBody() {
    const { src } = this;
    let j = this.i;
    while (j < src.length) {
      if (src[j] === '\\') {
        j += 2;
      } else if (src[j] === '`') {
        this.i = j + 1;
        return;
      } else if (src.startsWith('${', j)) {
        this.braces.push('template');
        this.i = j + 2;
        return;
      } else {
        j += 1;
      }
    }
    this.i = src.length;
  }

  brace(ch) {
    if (ch === '}' && this.braces.at(-1) === 'template') {
      this.braces.pop();
      this.push('template');
      this.i += 1;
      this.templateBody();
      return;
    }
    if (ch === '{') this.braces.push('code');
    else this.braces.pop();
    this.push('punct', ch);
    this.i += 1;
  }

  slash() {
    const prev = this.tokens.at(-1);
    if (prev?.type === 'punct' && (prev.value === ')' || prev.value === '}')) {
      if (this.src.slice(this.i + 1, this.lineEnd(this.i)).includes('/')) {
        this.safeFrom = this.i;
        return;
      }
    } else if (startsRegex(prev)) {
      this.regex();
      return;
    }
    this.push('punct', '/');
    this.i += 1;
  }

  regex() {
    const { src } = this;
    let j = this.i + 1;
    let inClass = false;
    while (j < src.length && src[j] !== '\n') {
      const ch = src[j];
      j += ch === '\\' && src[j + 1] !== '\n' ? 2 : 1;
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) break;
    }
    while (j < src.length && /[a-z]/i.test(src[j])) j += 1;
    this.push('regex');
    this.i = j;
  }

  number() {
    let j = this.i + 1;
    while (j < this.src.length && /[\w.]/.test(this.src[j])) j += 1;
    this.push('number');
    this.i = j;
  }

  word() {
    const word = readWord(this.src, this.i);
    if (!word) return false;
    this.push('ident', word.value);
    this.i = word.end;
    return true;
  }

  punct() {
    const { src, i } = this;
    let value = String.fromCodePoint(src.codePointAt(i));
    if (src.startsWith('...', i)) value = '...';
    else if (src.startsWith('?.', i) && !/\d/.test(src[i + 2] ?? '')) value = '?.';
    this.push('punct', value);
    this.i += value.length;
  }
}

function noteWord(value, afterDot, requireOk, flags) {
  if (afterDot) return;
  if (value === 'require' && !requireOk) flags.require = true;
  if (FORBIDDEN_IDENTIFIERS.has(value)) flags.forbidden = true;
  if (value === 'import') flags.import = true;
}

/** True when tokens[k] (the word require) is require('<allowed literal>'). */
function isAllowedRequire(tokens, k) {
  const [open, arg, close] = tokens.slice(k + 1, k + 4);
  return open?.type === 'punct' && open.value === '('
    && arg?.type === 'string' && !arg.backslash && ALLOWED_REQUIRE.test(arg.value)
    && close?.type === 'punct' && close.value === ')';
}

/** Checks every word of `text` as code (the safe side after an ambiguous '/'). */
function scanWords(text, flags) {
  let i = 0;
  let lastNonSpace = '';
  while (i < text.length) {
    const word = readWord(text, i);
    if (word) {
      noteWord(word.value, lastNonSpace === '.', false, flags);
      lastNonSpace = 'a';
      i = word.end;
    } else {
      if (!/\s/.test(text[i])) lastNonSpace = text[i];
      i += 1;
    }
  }
}

/**
 * Checks a reproducing test's source before it is run, so a test can't forge its own result or reach the machine. Pure.
 * It is a static screen, not a sandbox.
 *
 * @param {string} source  The proof file's text (CommonJS).
 * @returns {{ ok: boolean, reasons: string[] }}  ok = reasons is empty. reasons: distinct codes, in this order:
 *   'require_not_allowed'   the word `require` appears in code other than as a call require('<allowed>') holding one
 *                           plain single- or double-quoted string literal with no backslash (spaces and comments around
 *                           it are fine; a template literal or any other expression is not). Allowed: 'node:test',
 *                           'node:assert', 'node:assert/strict', 'dayjs', and 'dayjs/plugin/<name>' where <name> is
 *                           letters, digits, '_' or '-' only. A property named require (x.require(...)) is not counted.
 *   'forbidden_identifier'  any of process, globalThis, global, eval, Function, module, exports, __dirname, __filename
 *                           used as an identifier in code: whole word, case-sensitive, and not a property name right
 *                           after '.' or '?.' (an object key like { module: 1 } does count). Unicode escapes in
 *                           identifiers are decoded first. Words inside comments, and inside string or template text,
 *                           don't count; code inside a template's ${ } does count.
 *   'import_not_allowed'    the keyword import in code (import('x'), import x from 'y', import.meta); x.import doesn't count.
 *   'marker_in_source'      the text of RESULT_MARKER ('@@STILL_BROKEN_REPRO@@') anywhere, comments and strings included.
 * Comments: // and block comments, a #! first line, and HTML-like <!-- (anywhere) and --> (at the start of a line).
 * A quoted string ends at its closing quote or at the end of its line. Words inside a regular-expression literal don't
 * count. Exception (safe side): a '/' right after ')' or '}' that could start a regular expression ending on the same
 * line may also be a division, so from that '/' to the end of the source every word counts as code, inside comments
 * and strings too. A '/' after ')' or '}' with no closing '/' on its line is just a division.
 * @throws {TypeError} when source is not a string.
 *
 * @example checkProofSource("// run_repro sets process.env.TZ\nconst test = require('node:test');\nconst dayjs = require('dayjs');\ntest('x', () => {});")
 *   // → { ok: true, reasons: [] }
 * @example checkProofSource("const fs = require('fs');\nprocess.on('exit', () => console.log('@@STILL_BROKEN_REPRO@@{}'));")
 *   // → { ok: false, reasons: ['require_not_allowed', 'forbidden_identifier', 'marker_in_source'] }
 * @example checkProofSource("const s = 'process'; import('node:fs');")
 *   // → { ok: false, reasons: ['import_not_allowed'] }
 */
export function checkProofSource(source) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  const lexer = new ProofLexer(source).run();
  const flags = { require: false, forbidden: false, import: false };
  lexer.tokens.forEach((token, k) => {
    if (token.type !== 'ident') return;
    const prev = lexer.tokens[k - 1];
    const afterDot = prev?.type === 'punct' && (prev.value === '.' || prev.value === '?.');
    noteWord(token.value, afterDot, isAllowedRequire(lexer.tokens, k), flags);
  });
  if (lexer.safeFrom !== null) scanWords(source.slice(lexer.safeFrom), flags);
  const reasons = [];
  if (flags.require) reasons.push('require_not_allowed');
  if (flags.forbidden) reasons.push('forbidden_identifier');
  if (flags.import) reasons.push('import_not_allowed');
  if (source.includes(RESULT_MARKER)) reasons.push('marker_in_source');
  return { ok: reasons.length === 0, reasons };
}
