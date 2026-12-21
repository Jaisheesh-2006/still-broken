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

/** Collects string, number and boolean leaves of an expected value, depth-first. */
function leaves(value, out = []) {
  if (Array.isArray(value)) {
    for (const item of value) leaves(item, out);
  } else if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) leaves(item, out);
  } else if (['number', 'boolean'].includes(typeof value) || (typeof value === 'string' && value.trim() !== '')) {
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
 * @param {Array<{ method: string, expected: unknown, line?: number|null, column?: number|null }>} input.assertions  As
 *   run_repro recorded them while the test ran; line and column (from 1) are where the called method's name stands.
 * @param {string} [input.source]  The proof file's text, which line and column point into. Only true and false need it.
 * @returns {{ ok: boolean, reasons: string[],
 *   checked: Array<{ method: string, value: string|number|boolean, found: boolean }>,
 *   notFound: Array<string|number|boolean> }}
 *   checked: one entry per string, number or boolean LEAF of each assertion's expected value, in assertion order (arrays
 *     and objects walked depth-first; object KEYS are ignored, only values count).
 *   notFound: the distinct checked values not found in the issue text, in order ([] when all were found). Filled
 *     whether or not the test is ok: the Sceptic judges them when it is, the Reproducer sees them when it isn't.
 *   reasons: empty as soon as one checked value was found, even when others were not. When none was found, distinct
 *     codes in this order:
 *     'expected_not_in_issue'   at least one value was checked (so notFound is not empty);
 *     'no_expected_from_issue'  always (includes no assertions, or only skipped values).
 *   ok: reasons is empty.
 *
 * Skipped (never in checked): null, empty or whitespace-only strings, and every assertion whose method is 'ok', 'match'
 * or 'doesNotMatch'.
 *
 * TRUE and FALSE say nothing about where they come from, so one counts as found when the inputs of its assertion come
 * from the issue: at least one string or number in the asserted expression (the call's FIRST argument, found through
 * line and column) matches the issue text by the rules below. The source is read, never run. The inputs are:
 *   - every string, template without ${ } and number written in the expression, calls and nested functions included;
 *   - the same of whatever a name in it stands for: the value last assigned to that name before its use
 *     (`const input = '2018-04-01'`, `const bad = dayjs(input, format, true)`), followed as far as it goes;
 *   - for a name in the first parameter of a forEach or map callback, destructured or not, the same of what forEach or
 *     map is called on: an array written there, or a name or call that leads to one.
 * A format string (as in checkFormatPlugin) with no digit in it, such as 'YYYY-MM-DD', is never an input: it says how to
 * read the input. Nor is the module name in a require(...), which the name `dayjs` would lead to in every test, nor a
 * blank string. Property names, comments and the expected value don't count.
 * Otherwise the true or false is not found: also with no source, no line or column, a call that is not there, or a name
 * that can't be followed (a parameter of any other function, which also hides an outer name spelled the same). Whether true or false is what the issue expects is the
 * Sceptic's call.
 *
 * Matching (of expected values and of a boolean's inputs), after normalising BOTH the issue text and the value the same way:
 *   - every run of whitespace becomes one space; leading/trailing whitespace is trimmed;
 *   - the quote characters ' " ` ‘ ’ “ ” all become ";
 *   - in ISO date-times, an all-zero fraction (.0, .00, .000) between the seconds and 'Z' or an offset is dropped,
 *     so '2018-04-01T00:01:00.000Z' and '2018-04-01T00:01:00Z' match. A non-zero fraction such as '.500Z' is kept.
 *   - A STRING matches when its normalised form is a substring of the normalised text. Case-sensitive.
 *   - A NUMBER matches when String(n) occurs not preceded by a digit or '.', and not followed by a digit or by '.'
 *     plus a digit. 30 matches 'returns 30 days', 'got 30.' and '(30)', but NOT '300', '2030', '1.30' or '30.5'.
 *
 * @throws {TypeError} when issueText is not a string, assertions is not an array, or source is given and is not a string.
 *
 * @example checkTest({ issueText: 'strict parse of "2018-04-01 00:01:00 +0000" should be valid',
 *   assertions: [{ method: 'equal', expected: '2018-04-01 00:01:00 +0000' }, { method: 'ok', expected: true }] })
 *   // → { ok: true, reasons: [], checked: [{ method: 'equal', value: '2018-04-01 00:01:00 +0000', found: true }], notFound: [] }
 * @example // one value from the issue, one not (#1180) → no longer weak
 *   checkTest({ issueText: 'expected 30', assertions: [{ method: 'equal', expected: 30 }, { method: 'equal', expected: 31 }] })
 *   // → { ok: true, reasons: [], checked: [{ method: 'equal', value: 30, found: true }, { method: 'equal', value: 31, found: false }], notFound: [31] }
 * @example checkTest({ issueText: 'daysInMonth() returns 1, expected 30', assertions: [{ method: 'equal', expected: 31 }] })
 *   // → { ok: false, reasons: ['expected_not_in_issue', 'no_expected_from_issue'], checked: [{ method: 'equal', value: 31, found: false }], notFound: [31] }
 * @example // #929: the input is in the issue, so true counts
 *   checkTest({ issueText: 'dayjs("2018-04-01", format, true) is invalid', source: "assert.equal(dayjs('2018-04-01', 'YYYY-MM-DD', true).isValid(), true);",
 *     assertions: [{ method: 'equal', expected: true, line: 1, column: 8 }] })
 *   // → { ok: true, reasons: [], checked: [{ method: 'equal', value: true, found: true }], notFound: [] }
 * @example // the same with '2019-05-06' in the source → { ok: false, reasons: ['expected_not_in_issue', 'no_expected_from_issue'],
 *   //   checked: [{ method: 'equal', value: true, found: false }], notFound: [true] }
 * @example checkTest({ issueText: 'x', assertions: [{ method: 'strictEqual', expected: true }] })
 *   // no source → { ok: false, reasons: ['expected_not_in_issue', 'no_expected_from_issue'], checked: [{ method: 'strictEqual', value: true, found: false }], notFound: [true] }
 */
export function checkTest(input) {
  const { issueText, assertions, source } = input ?? {};
  if (typeof issueText !== 'string') throw new TypeError('issueText must be a string');
  if (!Array.isArray(assertions)) throw new TypeError('assertions must be an array');
  if (source !== undefined && typeof source !== 'string') throw new TypeError('source must be a string');
  const text = normalise(issueText);
  const inputsAt = inputReader(source ?? '');
  const checked = [];
  for (const assertion of assertions) {
    const { method, expected } = assertion;
    if (SKIPPED_METHODS.has(method)) continue;
    for (const value of leaves(expected)) {
      const known = typeof value === 'boolean' ? inputsAt(assertion).some((item) => found(text, item)) : found(text, value);
      checked.push({ method, value, found: known });
    }
  }
  const notFound = [...new Set(checked.filter((entry) => !entry.found).map((entry) => entry.value))];
  const reasons = [];
  if (!checked.some((entry) => entry.found)) {
    if (notFound.length > 0) reasons.push('expected_not_in_issue');
    reasons.push('no_expected_from_issue');
  }
  return { ok: reasons.length === 0, reasons, checked, notFound };
}

const ALLOWED_REQUIRE = /^(?:node:test|node:assert|node:assert\/strict|dayjs|dayjs\/plugin\/[A-Za-z0-9_-]+|dayjs\/locale\/[a-z0-9-]+)$/;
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
    /** True when a line ended since the last token. */
    this.newline = false;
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

  /** Adds the token that starts at this.i, so it must run before this.i moves past it. */
  push(type, value, extra = {}) {
    this.tokens.push({ type, value, at: this.i, newline: this.newline, ...extra });
    this.newline = false;
  }

  step() {
    const ch = this.src[this.i];
    if (/\s/.test(ch)) {
      if (ch === '\n') this.newline = true;
      this.i += 1;
    } else if (!this.skipComment()) this.token(ch);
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
    const start = this.i + 1;
    this.i = start;
    this.templateBody();
    if (this.src[this.i - 1] === '`' && this.i > start) this.tokens.at(-1).text = this.src.slice(start, this.i - 1);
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
    this.push('number', this.src.slice(this.i, j));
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
 *                           'node:assert', 'node:assert/strict', 'dayjs', 'dayjs/plugin/<name>' where <name> is
 *                           letters, digits, '_' or '-' only, and 'dayjs/locale/<name>' where <name> is lower-case
 *                           letters, digits or '-' only (so no '/', '.' or '..': 'dayjs/plugin/../locale/de' is not
 *                           allowed). A property named require (x.require(...)) is not counted.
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

const CUSTOM_PARSE_FORMAT = 'dayjs/plugin/customParseFormat';
/** A dayjs format token: any upper-case one, a doubled lower-case one, or a lower-case one standing alone. */
const FORMAT_TOKEN = /[YMDHSXL]|hh|mm|ss|\b[hkmsx]\b/;

function isZoneName(text) {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: text });
    return true;
  } catch {
    return false;
  }
}

function isFormatString(text) {
  return FORMAT_TOKEN.test(text.replace(/\[[^[\]]*\]/g, ' ')) && !isZoneName(text);
}

const isPunct = (token, value) => token?.type === 'punct' && token.value === value;

/** Splits what is inside the bracket at tokens[open] on its top-level commas: one token array per part. */
function bracketParts(tokens, open) {
  const parts = [[]];
  let depth = 0;
  for (let k = open + 1; k < tokens.length; k += 1) {
    const token = tokens[k];
    const mark = token.type === 'punct' ? token.value : '';
    if (depth === 0 && [')', ']', '}'].includes(mark)) break;
    if (['(', '[', '{'].includes(mark)) depth += 1;
    else if ([')', ']', '}'].includes(mark)) depth -= 1;
    if (depth === 0 && mark === ',') parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts;
}

/** The strings an expression is known to hold: a plain string or template, an array of them, or a name bound to one. */
function knownStrings(expression, bindings) {
  const [first] = expression;
  if (isPunct(first, '[') && isPunct(expression.at(-1), ']')) {
    return bracketParts(expression, 0).flatMap((part) => knownStrings(part, bindings));
  }
  if (expression.length !== 1) return [];
  if (first.type === 'string') return [first.value];
  if (first.type === 'template' && typeof first.text === 'string') return [first.text];
  return first.type === 'ident' ? bindings.get(first.value) ?? [] : [];
}

/** The value written after `<name> =` when it is a string, a template or an array: its tokens, else []. */
function literalAfter(tokens, k) {
  const first = tokens[k];
  let expression = [first];
  if (isPunct(first, '[')) {
    const inside = bracketParts(tokens, k).flatMap((part, i) => (i === 0 ? part : [{ type: 'punct', value: ',' }, ...part]));
    expression = [first, ...inside, { type: 'punct', value: ']' }];
  } else if (first?.type !== 'string' && first?.type !== 'template') {
    return [];
  }
  const next = tokens[k + expression.length];
  const goesOn = next?.type === 'punct' && !['}', ';', ',', ')'].includes(next.value);
  return goesOn ? [] : expression;
}

/** True when tokens[k] is a name followed by '=' (`<name> = ...`), not a property. */
function isAssigned(tokens, k) {
  return tokens[k].type === 'ident' && isPunct(tokens[k + 1], '=') && !isPunct(tokens[k - 1], '.');
}

/** Which names hold known strings, and which names are dayjs itself. */
function readBindings(tokens) {
  const strings = new Map();
  const dayjsNames = new Set(['dayjs']);
  tokens.forEach((token, k) => {
    if (!isAssigned(tokens, k)) return;
    if (tokens[k + 2]?.value === 'require' && tokens[k + 4]?.type === 'string' && tokens[k + 4].value === 'dayjs') {
      dayjsNames.add(token.value);
      return;
    }
    const values = knownStrings(literalAfter(tokens, k + 2), strings);
    if (values.length > 0) strings.set(token.value, [...(strings.get(token.value) ?? []), ...values]);
  });
  return { strings, dayjsNames };
}

const OPENERS = new Set(['(', '[', '{']);
const CLOSERS = new Set([')', ']', '}']);
const isOneOf = (token, marks) => token?.type === 'punct' && marks.has(token.value);
const isDot = (token) => isPunct(token, '.') || isPunct(token, '?.');

/** True when tokens[k] starts a new statement on a new line though no ';' was written before it. */
function startsStatement(tokens, k) {
  const before = tokens[k - 1];
  return tokens[k].newline && tokens[k].type !== 'punct' && (before.type !== 'punct' || isOneOf(before, CLOSERS));
}

/** The expression that starts at tokens[k]: up to a top-level ',' or ';', the end of its bracket, or the next statement. */
function expressionFrom(tokens, k) {
  let depth = 0;
  let end = k;
  for (; end < tokens.length; end += 1) {
    const token = tokens[end];
    if (depth === 0) {
      if (isOneOf(token, CLOSERS) || isPunct(token, ',') || isPunct(token, ';')) break;
      if (end > k && startsStatement(tokens, end)) break;
    }
    if (isOneOf(token, OPENERS)) depth += 1;
    else if (isOneOf(token, CLOSERS)) depth -= 1;
  }
  return tokens.slice(k, end);
}

/** Where the bracket closed by tokens[close] opens, or -1. */
function openerOf(tokens, close) {
  let depth = 0;
  for (let k = close; k >= 0; k -= 1) {
    if (isOneOf(tokens[k], CLOSERS)) depth += 1;
    else if (isOneOf(tokens[k], OPENERS)) depth -= 1;
    if (depth === 0) return k;
  }
  return -1;
}

/** What a method is called on: the expression that ends right before tokens[dot], e.g. `['a', 'b']` or `Object.keys(x)`. */
function receiverOf(tokens, dot) {
  let k = dot - 1;
  let start = dot;
  while (k >= 0) {
    const bracket = isOneOf(tokens[k], CLOSERS);
    if (bracket) k = openerOf(tokens, k);
    if (k < 0) break;
    start = k;
    const before = tokens[k - 1];
    if (isDot(before)) k -= 2;
    else if (bracket && !isPunct(tokens[k], '{') && (before?.type === 'ident' || isPunct(before, ')') || isPunct(before, ']'))) k -= 1;
    else break;
  }
  return tokens.slice(start, dot);
}

/** Where the bracket opened by tokens[open] closes (past the last token when it never does). */
function closerOf(tokens, open) {
  return bracketParts(tokens, open).reduce((k, part) => k + part.length + 1, open);
}

/** Words that can stand before `(...) {` without starting a function. */
const CONTROL_WORDS = new Set(['if', 'for', 'while', 'switch', 'with']);

/**
 * The function whose parameters start at tokens[k] (`function name(...) {`, a method, a catch clause) or whose arrow is
 * there: { open, close, body } token indexes, or null. open === close for a bare `x => ...`.
 */
function functionAt(tokens, k) {
  const before = tokens[k - 1];
  if (!before) return null;
  if (isPunct(tokens[k], '=') && isPunct(tokens[k + 1], '>')) {
    const open = isPunct(before, ')') ? openerOf(tokens, k - 1) : k - 1;
    return open === -1 ? null : { open, close: k - 1, body: k + 2 };
  }
  const named = isPunct(before, '*') || (before.type === 'ident' && !CONTROL_WORDS.has(before.value));
  if (!named || !isPunct(tokens[k], '(')) return null;
  const close = closerOf(tokens, k);
  return isPunct(tokens[close + 1], '{') ? { open: k, close, body: close + 1 } : null;
}

/** The names one parameter declares: `x`, `[a, b]`, `{ a, key: b }`, `x = 1`; not its keys or default values. */
function parameterNames(part) {
  const names = [];
  let k = 0;
  while (k < part.length) {
    if (part[k].type === 'ident' && !isPunct(part[k + 1], ':')) names.push(part[k].value);
    k += isPunct(part[k], '=') ? expressionFrom(part, k + 1).length + 1 : 1;
  }
  return names;
}

/** What forEach or map is called on when the function whose parameters open at tokens[open] is its callback, else []. */
function callbackReceiver(tokens, open) {
  let start = open;
  while (tokens[start - 1]?.type === 'ident' || isPunct(tokens[start - 1], '*')) start -= 1;
  const method = tokens[start - 2];
  const isLoop = method?.type === 'ident' && ['forEach', 'map'].includes(method.value) && isDot(tokens[start - 3]);
  return isLoop && isPunct(tokens[start - 1], '(') ? receiverOf(tokens, start - 3) : [];
}

/** The bindings of one function: its parameters stand for nothing known, a loop callback's first one for the receiver. */
function parameterBindings(tokens, { open, close, body }) {
  const parts = open === close ? [[tokens[open]]] : bracketParts(tokens, open);
  const end = isPunct(tokens[body], '{') ? closerOf(tokens, body) : body + expressionFrom(tokens, body).length - 1;
  const until = tokens[end]?.at ?? Infinity;
  const receiver = callbackReceiver(tokens, open);
  return parts.flatMap((part, i) => parameterNames(part).map((name) => ({
    name, expression: i === 0 ? receiver : [], after: tokens[close].at, until,
  })));
}

/**
 * What each name stands for, and where: { name, expression, after, until }, ordered by `after`. A name used at a
 * position p with after < p <= until stands for the tokens of `expression`, which all come before p, so following names
 * ends. The last such entry is the one that holds at p.
 */
function readSources(tokens) {
  const functions = tokens.map((_, k) => functionAt(tokens, k)).filter((found) => found !== null);
  const isDefault = (k) => functions.some(({ open, close }) => open < k && k < close);
  const assigned = tokens.flatMap((token, k) => {
    if (!isAssigned(tokens, k) || isDefault(k)) return [];
    const expression = expressionFrom(tokens, k + 2);
    if (expression.length === 0 || isPunct(expression[0], '=') || isPunct(expression[0], '>')) return [];
    return [{ name: token.value, expression, after: expression.at(-1).at, until: Infinity }];
  });
  const parameters = functions.flatMap((found) => parameterBindings(tokens, found));
  return [...assigned, ...parameters].sort((a, b) => a.after - b.after);
}

/** True when tokens[k] is a word that names a property: `x.name` or `{ name: ... }`. */
function isPropertyName(tokens, k) {
  const before = tokens[k - 1];
  return isDot(before) || (isPunct(tokens[k + 1], ':') && (isPunct(before, '{') || isPunct(before, ',')));
}

/** The string or number a token writes, or undefined; a blank string or a format string without a digit is no input. */
function inputValue(token) {
  if (token.type === 'number') {
    const value = Number(token.value.replaceAll('_', ''));
    return Number.isNaN(value) ? undefined : value;
  }
  const text = token.type === 'template' ? token.text : token.value;
  if (!['string', 'template'].includes(token.type) || typeof text !== 'string' || text.trim() === '') return undefined;
  return isFormatString(text) && !/\d/.test(text) ? undefined : text;
}

/** Every string and number an expression holds, its names followed to what they stand for. */
function inputsOf(expression, sources) {
  const inputs = [];
  const queue = [expression];
  const seen = new Set();
  for (const part of queue) {
    part.forEach((token, k) => {
      const isModule = isPunct(part[k - 1], '(') && part[k - 2]?.type === 'ident' && part[k - 2].value === 'require';
      const value = token.type === 'ident' || isModule ? undefined : inputValue(token);
      if (value !== undefined) inputs.push(value);
      if (token.type !== 'ident' || isPropertyName(part, k)) return;
      const source = sources.findLast((s) => s.name === token.value && s.after < token.at && token.at <= s.until);
      if (!source || seen.has(source)) return;
      seen.add(source);
      queue.push(source.expression);
    });
  }
  return inputs;
}

/** Reads the source once; returns the function that lists the inputs of the assertion recorded at { line, column }. */
function inputReader(source) {
  const { tokens } = new ProofLexer(source).run();
  const sources = readSources(tokens);
  const lines = source.split('\n');
  return ({ line, column }) => {
    if (!Number.isInteger(line) || !Number.isInteger(column) || line < 1 || line > lines.length) return [];
    const at = lines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, column - 1);
    const k = tokens.findIndex((token) => token.at === at && token.type === 'ident');
    return k !== -1 && isPunct(tokens[k + 1], '(') ? inputsOf(bracketParts(tokens, k + 1)[0], sources) : [];
  };
}

/** Where the argument list opens when tokens[k] starts dayjs(...) or dayjs.utc(...), else -1. */
function dayjsCallAt(tokens, k, dayjsNames) {
  if (tokens[k].type !== 'ident' || !dayjsNames.has(tokens[k].value) || isPunct(tokens[k - 1], '.')) return -1;
  if (isPunct(tokens[k + 1], '(')) return k + 1;
  const utc = isPunct(tokens[k + 1], '.') && tokens[k + 2]?.type === 'ident' && tokens[k + 2].value === 'utc';
  return utc && isPunct(tokens[k + 3], '(') ? k + 3 : -1;
}

function requiresPlugin(tokens) {
  return tokens.some((token, k) => token.type === 'ident' && token.value === 'require' && isPunct(tokens[k + 1], '(')
    && tokens[k + 2]?.type === 'string' && tokens[k + 2].value === CUSTOM_PARSE_FORMAT);
}

/**
 * True when a test's code has require('dayjs/plugin/customParseFormat'), the call checkFormatPlugin asks for. Pure and
 * static; the same words in a comment or inside a string don't count.
 * @param {string} source  The proof file's text (CommonJS).
 * @returns {boolean}
 * @throws {TypeError} when source is not a string.
 * @example loadsCustomParseFormat("dayjs.extend(require('dayjs/plugin/customParseFormat'));")  // → true
 * @example loadsCustomParseFormat("// require('dayjs/plugin/customParseFormat')\ndayjs('2020-01-01');")  // → false
 */
export function loadsCustomParseFormat(source) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  return requiresPlugin(new ProofLexer(source).run().tokens);
}

const MAX_INPUT_LENGTH = 40;

/**
 * What a proof tests, as far as code can compare two proofs: the plugins it loads and the plain values it holds. Pure and
 * static; comments don't count.
 * @param {string} source  The proof file's text (CommonJS).
 * @returns {{ plugins: string[], inputs: string[] }}  Both distinct and sorted. plugins: the names in
 *   require('dayjs/plugin/<name>'). inputs: every quoted string of 1 to 40 characters that holds a digit, without test
 *   titles (the first argument of test, it or describe) and require names, e.g. '0001-01-01'.
 * @throws {TypeError} when source is not a string.
 * @example proofLiterals("const utc = require('dayjs/plugin/utc');\ntest('parses 2020', () => { assert.equal(dayjs.utc('2020-01-01').year(), 2020); });")
 *   // → { plugins: ['utc'], inputs: ['2020-01-01'] }
 */
export function proofLiterals(source) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  const { tokens } = new ProofLexer(source).run();
  const plugins = new Set();
  const inputs = new Set();
  tokens.forEach((token, k) => {
    if (token.type !== 'string') return;
    const callee = isPunct(tokens[k - 1], '(') && tokens[k - 2]?.type === 'ident' ? tokens[k - 2].value : null;
    if (callee === 'require') {
      if (token.value.startsWith('dayjs/plugin/')) plugins.add(token.value.slice('dayjs/plugin/'.length));
    } else if (!['test', 'it', 'describe'].includes(callee) && token.value.length <= MAX_INPUT_LENGTH && /\d/.test(token.value)) {
      inputs.add(token.value);
    }
  });
  return { plugins: [...plugins].sort((a, b) => a.localeCompare(b)), inputs: [...inputs].sort((a, b) => a.localeCompare(b)) };
}

/**
 * Finds a test that parses with a format string but does not load the plugin that reads one. Core dayjs ignores the
 * second argument, so such a test fails whatever dayjs does and would be recorded as a bug (#2382, #933). Pure and
 * static: the source is never run.
 *
 * Flagged: a call dayjs(x, f, ...) or dayjs.utc(x, f, ...) (utc parses the same way) whose second argument f is a
 * format string, or an array holding at least one, in a source without require('dayjs/plugin/customParseFormat') in
 * code. dayjs is the name `dayjs` or any name assigned require('dayjs').
 * f counts when it is written there as a plain string or a template without ${ }, as an array of those, or as a name
 * the source assigns one of those (`const format = 'YYYY-MM-DD'`). Any other f (a function parameter, a destructured
 * value, a concatenation, an object, null) is unknown and is not flagged.
 * A format string holds a dayjs format token (Y, M, D, H, S, X or L; hh, mm or ss; h, k, m, s or x standing alone)
 * outside [escaped] text, and is not a time zone name Intl accepts.
 * Never flagged: dayjs.tz(x, '<zone>') and every other method, a second argument that is a zone, and calls inside
 * comments or strings.
 *
 * @param {string} source  The proof file's text (CommonJS).
 * @returns {{ ok: boolean, reasons: string[] }}  reasons: [] or ['missing_plugin:customParseFormat']; ok = it is empty.
 * @throws {TypeError} when source is not a string.
 * @example checkFormatPlugin("const dayjs = require('dayjs');\ndayjs('230701', 'YYMMDD');")
 *   // → { ok: false, reasons: ['missing_plugin:customParseFormat'] }
 * @example checkFormatPlugin("const dayjs = require('dayjs');\ndayjs.extend(require('dayjs/plugin/customParseFormat'));\ndayjs('230701', 'YYMMDD');")
 *   // → { ok: true, reasons: [] }
 * @example checkFormatPlugin("const formats = ['h:mm A', 'YYYY'];\ndayjs('3:03 PM', formats);")  // → { ok: false, reasons: ['missing_plugin:customParseFormat'] }
 * @example checkFormatPlugin("dayjs.tz('2020-01-01', 'America/New_York');")  // → { ok: true, reasons: [] }
 */
export function checkFormatPlugin(source) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  const { tokens } = new ProofLexer(source).run();
  if (requiresPlugin(tokens)) return { ok: true, reasons: [] };
  const { strings, dayjsNames } = readBindings(tokens);
  const missing = tokens.some((_, k) => {
    const open = dayjsCallAt(tokens, k, dayjsNames);
    const format = open === -1 ? undefined : bracketParts(tokens, open)[1];
    return format !== undefined && format.length > 0 && knownStrings(format, strings).some(isFormatString);
  });
  return missing ? { ok: false, reasons: ['missing_plugin:customParseFormat'] } : { ok: true, reasons: [] };
}
