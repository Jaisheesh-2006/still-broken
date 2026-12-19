import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkTest, checkProofSource } from '../../src/tools/check_test.js';

const NOT_IN_ISSUE = 'expected_not_in_issue';
const NONE_FROM_ISSUE = 'no_expected_from_issue';

function check(issueText, assertions) {
  return checkTest({ issueText, assertions });
}

function eq(expected, method = 'equal') {
  return { method, expected };
}

function foundFlags(result) {
  return result.checked.map((c) => c.found);
}

function values(result) {
  return result.checked.map((c) => c.value);
}

// ---------------------------------------------------------------- contract examples

test('example: strict parse string found in the issue, ok assertion skipped', () => {
  const result = checkTest({
    issueText: 'strict parse of "2018-04-01 00:01:00 +0000" should be valid',
    assertions: [
      { method: 'equal', expected: '2018-04-01 00:01:00 +0000' },
      { method: 'ok', expected: true },
    ],
  });
  assert.deepEqual(result, {
    ok: true,
    reasons: [],
    checked: [{ method: 'equal', value: '2018-04-01 00:01:00 +0000', found: true }],
  });
});

test('example: a number that is not in the issue gives both reasons', () => {
  const result = checkTest({
    issueText: 'daysInMonth() returns 1, expected 30',
    assertions: [{ method: 'equal', expected: 31 }],
  });
  assert.deepEqual(result, {
    ok: false,
    reasons: [NOT_IN_ISSUE, NONE_FROM_ISSUE],
    checked: [{ method: 'equal', value: 31, found: false }],
  });
});

test('example: only a boolean expected value leaves nothing checked', () => {
  const result = checkTest({
    issueText: 'x',
    assertions: [{ method: 'strictEqual', expected: true }],
  });
  assert.deepEqual(result, { ok: false, reasons: [NONE_FROM_ISSUE], checked: [] });
});

test('example: an array of strings is walked, both leaves found', () => {
  const result = checkTest({
    issueText: 'I expect 36 months and 9999 months',
    assertions: [{ method: 'deepStrictEqual', expected: ['36 months', '9999 months'] }],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.deepEqual(result.checked, [
    { method: 'deepStrictEqual', value: '36 months', found: true },
    { method: 'deepStrictEqual', value: '9999 months', found: true },
  ]);
});

// ---------------------------------------------------------------- errors

test('throws TypeError when issueText is not a string', () => {
  for (const issueText of [undefined, null, 42, {}, ['text'], true]) {
    assert.throws(
      () => checkTest({ issueText, assertions: [] }),
      TypeError,
      `issueText ${JSON.stringify(issueText)}`,
    );
  }
});

test('throws TypeError when assertions is not an array', () => {
  for (const assertions of [undefined, null, 'equal', 42, {}, { length: 0 }]) {
    assert.throws(
      () => checkTest({ issueText: 'text', assertions }),
      TypeError,
      `assertions ${JSON.stringify(assertions)}`,
    );
  }
});

// ---------------------------------------------------------------- reasons and ok

test('no assertions at all: not ok, only no_expected_from_issue', () => {
  assert.deepEqual(check('anything', []), {
    ok: false,
    reasons: [NONE_FROM_ISSUE],
    checked: [],
  });
});

test('an empty issue text is allowed and finds nothing', () => {
  const result = check('', [eq('abc')]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [NOT_IN_ISSUE, NONE_FROM_ISSUE]);
  assert.deepEqual(foundFlags(result), [false]);
});

test('all checked values found: ok with no reasons', () => {
  const result = check('expected "foo" and 12 here', [eq('foo'), eq(12)]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.deepEqual(foundFlags(result), [true, true]);
});

test('one found and one not found: only expected_not_in_issue', () => {
  const result = check('the result should be foo', [eq('foo'), eq('bar')]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [NOT_IN_ISSUE]);
  assert.deepEqual(foundFlags(result), [true, false]);
});

test('none found: both reasons, in the documented order, each once', () => {
  const result = check('nothing relevant', [eq('foo'), eq('bar'), eq(7)]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [NOT_IN_ISSUE, NONE_FROM_ISSUE]);
  assert.deepEqual(foundFlags(result), [false, false, false]);
});

test('only skipped values: no_expected_from_issue and nothing checked', () => {
  const result = check('some text true null', [
    eq(true),
    eq(false),
    eq(null),
    eq(''),
    eq('   '),
    eq('\n\t '),
    eq('text', 'ok'),
  ]);
  assert.deepEqual(result, { ok: false, reasons: [NONE_FROM_ISSUE], checked: [] });
});

test('skipped values mixed with a found value do not cause a reason', () => {
  const result = check('should return foo', [
    eq(true, 'ok'),
    eq(null),
    eq('', 'equal'),
    eq('foo'),
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
  assert.deepEqual(result.checked, [{ method: 'equal', value: 'foo', found: true }]);
});

// ---------------------------------------------------------------- skipped methods

test('methods ok, match and doesNotMatch are never checked', () => {
  for (const method of ['ok', 'match', 'doesNotMatch']) {
    const result = check('has abc and 5', [
      eq('not in the issue', method),
      eq(99, method),
      eq(['also', 'missing'], method),
    ]);
    assert.deepEqual(
      result,
      { ok: false, reasons: [NONE_FROM_ISSUE], checked: [] },
      `method ${method}`,
    );
  }
});

test('other methods are checked and the method name is recorded', () => {
  const methods = ['equal', 'strictEqual', 'deepEqual', 'deepStrictEqual', 'notEqual', 'notStrictEqual'];
  for (const method of methods) {
    const result = check('abc', [eq('abc', method)]);
    assert.deepEqual(
      result.checked,
      [{ method, value: 'abc', found: true }],
      `method ${method}`,
    );
  }
});

test('checked follows assertion order across methods', () => {
  const result = check('first second 3', [
    eq('first', 'equal'),
    eq('skipped', 'ok'),
    eq('second', 'strictEqual'),
    eq(3, 'deepEqual'),
  ]);
  assert.deepEqual(result.checked, [
    { method: 'equal', value: 'first', found: true },
    { method: 'strictEqual', value: 'second', found: true },
    { method: 'deepEqual', value: 3, found: true },
  ]);
});

// ---------------------------------------------------------------- walking arrays and objects

test('arrays and objects are walked depth-first, keys are ignored', () => {
  const result = check('values 1 x y 2', [
    eq({ alpha: [1, { beta: 'x' }, false, null], gamma: 'y', delta: { epsilon: 2 } }, 'deepEqual'),
  ]);
  assert.deepEqual(values(result), [1, 'x', 'y', 2]);
  assert.deepEqual(foundFlags(result), [true, true, true, true]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
});

test('object keys never count, even when they are absent from the issue', () => {
  const result = check('the answer is hello', [eq({ someKeyNotInIssue: 'hello' })]);
  assert.equal(result.ok, true);
  assert.deepEqual(values(result), ['hello']);
});

test('object keys never count, even when they are present in the issue', () => {
  const result = check('someKey is mentioned but 5 is the value', [eq({ someKey: 5 })]);
  assert.deepEqual(result.checked, [{ method: 'equal', value: 5, found: true }]);
});

test('nested leaves: found and missing values are reported individually', () => {
  const result = check('wanted "red" and 3', [eq([['red', 'blue'], [3, 4]], 'deepStrictEqual')]);
  assert.deepEqual(values(result), ['red', 'blue', 3, 4]);
  assert.deepEqual(foundFlags(result), [true, false, true, false]);
  assert.deepEqual(result.reasons, [NOT_IN_ISSUE]);
  assert.equal(result.ok, false);
});

test('empty arrays and objects contribute no leaves', () => {
  assert.deepEqual(check('text', [eq([]), eq({})]), {
    ok: false,
    reasons: [NONE_FROM_ISSUE],
    checked: [],
  });
});

test('skipped leaves inside containers (booleans, null, blank strings) are dropped', () => {
  const result = check('only abc', [eq([true, null, '', '  ', 'abc', false])]);
  assert.deepEqual(result.checked, [{ method: 'equal', value: 'abc', found: true }]);
  assert.equal(result.ok, true);
});

test('does not mutate its input', () => {
  const input = Object.freeze({
    issueText: 'abc 1',
    assertions: Object.freeze([
      Object.freeze({ method: 'equal', expected: Object.freeze(['abc', 1]) }),
    ]),
  });
  const result = checkTest(input);
  assert.equal(result.ok, true);
});

// ---------------------------------------------------------------- string matching

test('a string matches as a substring of the issue', () => {
  const result = check('Invalid Date appears when parsing', [eq('Invalid Date'), eq('Invalid'), eq('pars')]);
  assert.deepEqual(foundFlags(result), [true, true, true]);
});

test('string matching is case-sensitive', () => {
  const result = check('prints hello world', [eq('Hello'), eq('hello')]);
  assert.deepEqual(foundFlags(result), [false, true]);
});

test('a numeric-looking string is matched as a plain substring', () => {
  const result = check('the value 300 appears', [eq('30')]);
  assert.deepEqual(result.checked, [{ method: 'equal', value: '30', found: true }]);
});

test('a string longer than the issue is not found', () => {
  assert.deepEqual(foundFlags(check('abc', [eq('abcdef')])), [false]);
});

// ---------------------------------------------------------------- normalisation

test('whitespace runs collapse to one space and the ends are trimmed', () => {
  const result = check('first   line\n\n\tsecond\t line   ', [
    eq('first line second line'),
    eq('  first\nline  '),
    eq('line\t\tsecond'),
  ]);
  assert.deepEqual(foundFlags(result), [true, true, true]);
});

test('whitespace normalisation applies to the issue text too', () => {
  const result = check('a\r\n b', [eq('a b')]);
  assert.deepEqual(foundFlags(result), [true]);
});

test('a leading or trailing-space value matches after trimming', () => {
  assert.deepEqual(foundFlags(check('say abc please', [eq('  abc  ')])), [true]);
});

test('all quote characters normalise to the same quote', () => {
  const quotes = ["'", '"', '`', '\u2018', '\u2019', '\u201C', '\u201D'];
  for (const inIssue of quotes) {
    for (const inValue of quotes) {
      const result = check(`got ${inIssue}hello${inIssue} back`, [eq(`${inValue}hello${inValue}`)]);
      assert.deepEqual(
        foundFlags(result),
        [true],
        `issue quote ${JSON.stringify(inIssue)} vs value quote ${JSON.stringify(inValue)}`,
      );
    }
  }
});

test('smart quotes in the issue match straight quotes in an apostrophe word', () => {
  assert.deepEqual(foundFlags(check('it\u2019s broken', [eq("it's broken")])), [true]);
});

test('quotes are normalised but other characters are not', () => {
  assert.deepEqual(foundFlags(check('got "hello" back', [eq('(hello)')])), [false]);
});

// ---------------------------------------------------------------- ISO date-time fractions

test('an all-zero fraction is dropped on both sides', () => {
  const zeroFractions = ['.0', '.00', '.000'];
  for (const fraction of zeroFractions) {
    const withFraction = `2018-04-01T00:01:00${fraction}Z`;
    const without = '2018-04-01T00:01:00Z';
    assert.deepEqual(
      foundFlags(check(`got ${without} here`, [eq(withFraction)])),
      [true],
      `value ${withFraction}, issue without fraction`,
    );
    assert.deepEqual(
      foundFlags(check(`got ${withFraction} here`, [eq(without)])),
      [true],
      `value without fraction, issue ${withFraction}`,
    );
  }
});

test('contract example: .000Z and no fraction normalise to the same text', () => {
  assert.deepEqual(
    foundFlags(check('date is 2018-04-01T00:01:00Z', [eq('2018-04-01T00:01:00.000Z')])),
    [true],
  );
  assert.deepEqual(
    foundFlags(check('date is 2018-04-01T00:01:00.000Z', [eq('2018-04-01T00:01:00Z')])),
    [true],
  );
});

test('an all-zero fraction is dropped before every offset form', () => {
  const offsets = ['+05:30', '-08:00', '+0530', '-0800', '+00:00'];
  for (const offset of offsets) {
    const withFraction = `2018-04-01T00:01:00.000${offset}`;
    const without = `2018-04-01T00:01:00${offset}`;
    assert.deepEqual(
      foundFlags(check(`got ${without} here`, [eq(withFraction)])),
      [true],
      `offset ${offset}, issue without fraction`,
    );
    assert.deepEqual(
      foundFlags(check(`got ${withFraction} here`, [eq(without)])),
      [true],
      `offset ${offset}, value without fraction`,
    );
  }
});

test('a non-zero fraction is kept', () => {
  assert.deepEqual(
    foundFlags(check('got 2018-04-01T00:01:00Z', [eq('2018-04-01T00:01:00.500Z')])),
    [false],
  );
  assert.deepEqual(
    foundFlags(check('got 2018-04-01T00:01:00.500Z', [eq('2018-04-01T00:01:00Z')])),
    [false],
  );
  assert.deepEqual(
    foundFlags(check('got 2018-04-01T00:01:00.500Z', [eq('2018-04-01T00:01:00.500Z')])),
    [true],
  );
  assert.deepEqual(
    foundFlags(check('got 2018-04-01T00:01:00.001Z', [eq('2018-04-01T00:01:00Z')])),
    [false],
  );
});

test('an ISO date-time inside a longer string is normalised too', () => {
  const result = check('the output was 2018-04-01T00:01:00Z exactly', [
    eq('the output was 2018-04-01T00:01:00.000Z exactly'),
  ]);
  assert.deepEqual(foundFlags(result), [true]);
});

// ---------------------------------------------------------------- number matching

const NUMBER_CASES = [
  // [issue text, number, should be found]
  ['returns 30 days', 30, true],
  ['got 30.', 30, true],
  ['got 30.\nNext line', 30, true],
  ['(30)', 30, true],
  ['30', 30, true],
  ['30 days', 30, true],
  ['days: 30, then more', 30, true],
  ['300', 30, false],
  ['2030', 30, false],
  ['1.30', 30, false],
  ['.30', 30, false],
  ['30.5', 30, false],
  ['30.0', 30, false],
  ['a 300 and 30 days', 30, true],
  ['a 30.5 then 30.', 30, true],
  ['2030 then 1.30 then 305, finally (30)', 30, true],
  ['diff -500', -500, true],
  ['-500', -500, true],
  ['value 500', -500, false],
  ['diff -5000', -500, false],
  ['seconds: 1.5 ', 1.5, true],
  ['1.55', 1.5, false],
  ['21.5', 1.5, false],
  ['v1.5.2', 1.5, false],
  ['sum is 0', 0, true],
  ['10', 0, false],
  ['0.5', 0, false],
];

for (const [text, n, expected] of NUMBER_CASES) {
  test(`number ${n} in ${JSON.stringify(text)} is ${expected ? 'found' : 'not found'}`, () => {
    const result = check(text, [eq(n)]);
    assert.deepEqual(result.checked, [{ method: 'equal', value: n, found: expected }]);
    assert.equal(result.ok, expected);
    assert.deepEqual(result.reasons, expected ? [] : [NOT_IN_ISSUE, NONE_FROM_ISSUE]);
  });
}

test('a number is matched against the whitespace-normalised issue', () => {
  assert.deepEqual(foundFlags(check('returns\n\n   30\tdays', [eq(30)])), [true]);
});

test('numbers and strings in one assertion are each matched by their own rule', () => {
  const result = check('expected 30 and "30 days"', [eq([30, '30 days', 31])]);
  assert.deepEqual(foundFlags(result), [true, true, false]);
  assert.deepEqual(result.reasons, [NOT_IN_ISSUE]);
});

// ================================================================ checkProofSource

const MARKER = '@@STILL_BROKEN_REPRO@@';
const REQUIRE_REASON = 'require_not_allowed';
const IDENT_REASON = 'forbidden_identifier';
const IMPORT_REASON = 'import_not_allowed';
const MARKER_REASON = 'marker_in_source';

function lines(...parts) {
  return parts.join('\n');
}

function reasonsOf(source) {
  return checkProofSource(source).reasons;
}

function assertClean(source, label) {
  assert.deepEqual(checkProofSource(source), { ok: true, reasons: [] }, label ?? source);
}

function assertOnly(source, reason, label) {
  assert.deepEqual(
    checkProofSource(source),
    { ok: false, reasons: [reason] },
    label ?? source,
  );
}

// ---------------------------------------------------------------- contract examples

test('proof: the real proofs/929.test.cjs is accepted', () => {
  const source = readFileSync(new URL('../../proofs/929.test.cjs', import.meta.url), 'utf8');
  assert.deepEqual(checkProofSource(source), { ok: true, reasons: [] });
});

test('proof example: a comment mentioning process.env.TZ and plain allowed requires is ok', () => {
  const source = lines(
    '// run_repro sets process.env.TZ',
    "const test = require('node:test');",
    "const dayjs = require('dayjs');",
    "test('x', () => {});",
  );
  assert.deepEqual(checkProofSource(source), { ok: true, reasons: [] });
});

test('proof example: fs require, process and the marker give three reasons in order', () => {
  const source = lines(
    "const fs = require('fs');",
    `process.on('exit', () => console.log('${MARKER}{}'));`,
  );
  assert.deepEqual(checkProofSource(source), {
    ok: false,
    reasons: [REQUIRE_REASON, IDENT_REASON, MARKER_REASON],
  });
});

test('proof example: the word process in a string is fine, import() is not', () => {
  assert.deepEqual(checkProofSource("const s = 'process'; import('node:fs');"), {
    ok: false,
    reasons: [IMPORT_REASON],
  });
});

// ---------------------------------------------------------------- shape and errors

test('proof: throws TypeError when source is not a string', () => {
  for (const source of [undefined, null, 42, {}, ['x'], true, Buffer.from('x')]) {
    assert.throws(() => checkProofSource(source), TypeError, `source ${String(source)}`);
  }
});

test('proof: an empty source is ok', () => {
  assert.deepEqual(checkProofSource(''), { ok: true, reasons: [] });
});

test('proof: the result is a plain object with exactly ok and reasons, and ok means no reasons', () => {
  for (const source of ['', "require('fs')", 'process', "import('x')", MARKER]) {
    const result = checkProofSource(source);
    assert.deepEqual(Object.keys(result).sort(), ['ok', 'reasons']);
    assert.ok(Array.isArray(result.reasons));
    assert.equal(result.ok, result.reasons.length === 0, source);
  }
});

test('proof: all four reasons appear once each, in the documented order', () => {
  const source = lines(
    "const fs = require('fs');",
    "const b = require('node:fs');",
    'process.exit(0); global.x = 1;',
    "import('x');",
    "import('y');",
    `// ${MARKER}`,
    `const m = '${MARKER}';`,
  );
  assert.deepEqual(checkProofSource(source), {
    ok: false,
    reasons: [REQUIRE_REASON, IDENT_REASON, IMPORT_REASON, MARKER_REASON],
  });
});

test('proof: reasons keep the documented order whatever the order in the source', () => {
  const source = lines(
    `const m = '${MARKER}';`,
    "import('x');",
    'eval("1");',
    "require('fs');",
  );
  assert.deepEqual(reasonsOf(source), [REQUIRE_REASON, IDENT_REASON, IMPORT_REASON, MARKER_REASON]);
});

test('proof: does not mutate or depend on earlier calls', () => {
  const bad = "require('fs')";
  assert.deepEqual(reasonsOf(bad), [REQUIRE_REASON]);
  assert.deepEqual(reasonsOf('const a = 1;'), []);
  assert.deepEqual(reasonsOf(bad), [REQUIRE_REASON]);
});

// ---------------------------------------------------------------- require

test('proof require: the allowed modules are accepted with single or double quotes', () => {
  const allowed = [
    'node:test',
    'node:assert',
    'node:assert/strict',
    'dayjs',
    'dayjs/plugin/utc',
    'dayjs/plugin/customParseFormat',
    'dayjs/plugin/relative_time',
    'dayjs/plugin/zh-cn',
    'dayjs/plugin/x2',
  ];
  for (const name of allowed) {
    assertClean(`const m = require('${name}');`, `single ${name}`);
    assertClean(`const m = require("${name}");`, `double ${name}`);
  }
});

test('proof require: a proof that requires every allowed module is ok', () => {
  assertClean(
    lines(
      "const test = require('node:test');",
      "const assert = require('node:assert/strict');",
      "const dayjs = require('dayjs');",
      "dayjs.extend(require('dayjs/plugin/customParseFormat'));",
      "dayjs.extend(require('dayjs/plugin/utc'));",
    ),
  );
});

test('proof require: spaces and comments around the string literal are fine', () => {
  assertClean("const d = require( 'dayjs' );");
  assertClean("const d = require(\t'dayjs'\t);");
  assertClean("const d = require(/* the library */ 'dayjs');");
  assertClean("const d = require('dayjs' /* the library */);");
  assertClean("const d = require(\n  'dayjs' // the library\n);");
});

test('proof require: modules that are not allowed are rejected', () => {
  const notAllowed = [
    'fs',
    'node:fs',
    'node:child_process',
    'child_process',
    'node:fs/promises',
    'path',
    'node:os',
    'node:assert/other',
    'node:testing',
    'dayjs/esm',
    'dayjs/locale/de',
    'dayjs/plugin/../x',
    'dayjs/plugin/a/b',
    'dayjs/plugin/a.b',
    'dayjs/plugin/a b',
    'dayjs/plugin/utc ',
    'dayjs ',
    ' dayjs',
    'DayJS',
    'dayjs2',
    './other',
    '../proofs/x.cjs',
  ];
  for (const name of notAllowed) {
    assertOnly(`const m = require('${name}');`, REQUIRE_REASON, `single ${JSON.stringify(name)}`);
    assertOnly(`const m = require("${name}");`, REQUIRE_REASON, `double ${JSON.stringify(name)}`);
  }
});

test('proof require: a non-literal argument is rejected', () => {
  assertOnly('const m = require(name);', REQUIRE_REASON);
  assertOnly("const m = require('da' + 'yjs');", REQUIRE_REASON);
  assertOnly('const m = require(`dayjs`);', REQUIRE_REASON);
  assertOnly('const m = require(`dayjs/plugin/${x}`);', REQUIRE_REASON);
  assertOnly("const m = require(['dayjs'][0]);", REQUIRE_REASON);
  assertOnly("const m = require(('dayjs'));", REQUIRE_REASON);
  assertOnly('const m = require();', REQUIRE_REASON);
  assertOnly('const m = require(42);', REQUIRE_REASON);
});

test('proof require: a backslash in the string literal is rejected', () => {
  assertOnly(String.raw`const m = require('day\u006as');`, REQUIRE_REASON);
  assertOnly(String.raw`const m = require("dayjs\x2fplugin\x2futc");`, REQUIRE_REASON);
  assertOnly(String.raw`const m = require('dayjs\\');`, REQUIRE_REASON);
});

test('proof require: uses of the word other than a plain call are rejected', () => {
  assertOnly('const r = require;', REQUIRE_REASON);
  assertOnly("const r = require; r('dayjs');", REQUIRE_REASON);
  assertOnly('const c = require.cache;', REQUIRE_REASON);
  assertOnly('const c = require.resolve("dayjs");', REQUIRE_REASON);
  assertOnly('const c = require.main;', REQUIRE_REASON);
  assertOnly("const r = require.bind(null)('dayjs');", REQUIRE_REASON);
  assertOnly("const r = (0, require)('dayjs');", REQUIRE_REASON);
});

test('proof require: one bad require among good ones gives the reason once', () => {
  const source = lines(
    "const a = require('dayjs');",
    "const b = require('fs');",
    "const c = require('node:test');",
    "const d = require('os');",
  );
  assert.deepEqual(reasonsOf(source), [REQUIRE_REASON]);
});

test('proof require: a property named require is not counted', () => {
  assertClean("const x = {}; x.require('anything');");
  assertClean('const x = {}; const y = x.require;');
  assertClean('const x = { a: { b: {} } }; x.a.b.require(name);');
});

test('proof require: longer words that merely contain require are not counted', () => {
  assertClean('const required = 1; const requires = 2; const myrequire = 3; const require2 = 4;');
  assertClean('function requireAll() {} requireAll();');
});

test('proof require: the word in comments and in string text is not counted', () => {
  assertClean("// require('fs')");
  assertClean("/* require('fs') */");
  assertClean("const s = \"call require('fs') here\";");
  assertClean("const s = 'require';");
  assertClean('const s = `require(name)`;');
  assertClean(lines('/*', " require('fs')", ' require.cache', '*/', 'const a = 1;'));
});

test('proof require: the word in code inside a template substitution is counted', () => {
  assertOnly('const s = `${require("fs")}`;', REQUIRE_REASON);
  assertOnly('const s = `${require}`;', REQUIRE_REASON);
});

// ---------------------------------------------------------------- forbidden identifiers

const FORBIDDEN = [
  'process',
  'globalThis',
  'global',
  'eval',
  'Function',
  'module',
  'exports',
  '__dirname',
  '__filename',
];

test('proof identifier: each forbidden identifier is rejected when used in code', () => {
  for (const word of FORBIDDEN) {
    assertOnly(`const a = ${word};`, IDENT_REASON, word);
    assertOnly(`${word}.x = 1;`, IDENT_REASON, `${word} at start`);
    assertOnly(`foo(${word});`, IDENT_REASON, `${word} as argument`);
    assertOnly(`const a = (${word});`, IDENT_REASON, `${word} in parentheses`);
    assertOnly(`const a = [${word}];`, IDENT_REASON, `${word} in array`);
  }
});

test('proof identifier: calling forms are rejected', () => {
  assertOnly('eval("1 + 1");', IDENT_REASON);
  assertOnly('new Function("return 1")();', IDENT_REASON);
  assertOnly('Function("return 1")();', IDENT_REASON);
  assertOnly("process.on('exit', () => {});", IDENT_REASON);
  assertOnly('process.env.TZ = "UTC";', IDENT_REASON);
  assertOnly('module.exports = {};', IDENT_REASON);
  assertOnly('exports.x = 1;', IDENT_REASON);
  assertOnly('const p = __dirname + __filename;', IDENT_REASON);
  assertOnly('globalThis.x = 1;', IDENT_REASON);
  assertOnly('global.x = 1;', IDENT_REASON);
});

test('proof identifier: several forbidden identifiers give the reason once', () => {
  assert.deepEqual(reasonsOf('process.exit(); global.x = 1; eval("1"); module.exports = 1;'), [IDENT_REASON]);
});

test('proof identifier: only whole words count', () => {
  assertClean(
    lines(
      'const processes = 1;',
      'const myGlobal = 2;',
      'const globals = 3;',
      'const evaluate = 4;',
      'const Functions = 5;',
      'const modules = 6;',
      'const exportsList = 7;',
      'const subprocess = 8;',
      'const preprocess = 9;',
      'const globalThisValue = 10;',
      'const my_module = 11;',
      'const evalResult = 12;',
    ),
  );
});

test('proof identifier: matching is case-sensitive', () => {
  assertClean(
    lines(
      'const Process = 1;',
      'const PROCESS = 2;',
      'const Global = 3;',
      'const GlobalThis = 4;',
      'const Eval = 5;',
      'const function_ = 6;',
      'const Module = 7;',
      'const Exports = 8;',
      'const __Dirname = 9;',
      'const __FILENAME = 10;',
    ),
  );
});

test('proof identifier: a property name right after . or ?. does not count', () => {
  assertClean('const d = {}; const x = d.global;');
  assertClean('const d = {}; const x = d?.global;');
  for (const word of FORBIDDEN) {
    assertClean(`const d = {}; const x = d.${word};`, `d.${word}`);
    assertClean(`const d = {}; const x = d?.${word};`, `d?.${word}`);
    assertClean(`const d = {}; d.${word} = 1;`, `assign d.${word}`);
    assertClean(`const d = {}; d.${word}(1);`, `call d.${word}`);
  }
});

test('proof identifier: a forbidden word at the start of a chain still counts after a property', () => {
  assertOnly('const d = {}; const x = d.a + process;', IDENT_REASON);
  assertClean('const d = {}; const x = d.process.env;', 'process right after a dot is a property, the rest is a property chain');
});

test('proof identifier: an object key named like a forbidden word does count', () => {
  assertOnly('const o = { module: 1 };', IDENT_REASON);
  assertOnly('const o = { process: 1, other: 2 };', IDENT_REASON);
  assertOnly('const o = { a: 1, global: 2 };', IDENT_REASON);
});

test('proof identifier: unicode escapes in identifiers are decoded first', () => {
  assertOnly(String.raw`\u0070rocess.exit(0);`, IDENT_REASON);
  assertOnly(String.raw`glob\u0061l.x = 1;`, IDENT_REASON);
  assertOnly(String.raw`const a = \u0065val;`, IDENT_REASON);
  assertOnly(String.raw`\u0070\u0072\u006f\u0063\u0065\u0073\u0073.exit(0);`, IDENT_REASON);
});

test('proof identifier: words inside comments do not count', () => {
  assertClean('// process.exit(0)');
  assertClean('/* process global eval Function module exports __dirname __filename */');
  assertClean(lines('/*', ' process.exit(0);', ' module.exports = 1;', '*/', 'const a = 1;'));
  assertClean('const a = 1; // globalThis is not used');
  assertClean('const a = 1; /* process */ const b = 2;');
});

test('proof identifier: code after a block comment on the same line is still checked', () => {
  assertOnly('/* harmless */ process.exit(0);', IDENT_REASON);
  assertOnly(lines('/* one', 'two */ process.exit(0);'), IDENT_REASON);
});

test('proof identifier: a line comment ends at the end of its line', () => {
  assertOnly(lines('// process is not checked here', 'process.exit(0);'), IDENT_REASON);
});

test('proof identifier: words inside string text do not count', () => {
  assertClean("const s = 'process';");
  assertClean('const s = "global";');
  assertClean("const s = 'use eval and Function and module.exports and __dirname';");
  assertClean('const s = `process`;');
  assertClean('const s = `multi\nprocess\nline`;');
  assertClean("const s = 'say \\'process\\' loudly';");
  assertClean('const s = "say \\"process\\" loudly";');
  assertClean("const s = \"it's process\";");
});

test('proof identifier: code inside a template substitution counts', () => {
  assertOnly('const s = `${process.env.TZ}`;', IDENT_REASON);
  assertOnly('const s = `a ${eval("1")} b`;', IDENT_REASON);
  assertOnly('const s = `text ${ globalThis } text`;', IDENT_REASON);
  assertOnly('const s = `${ module }`;', IDENT_REASON);
});

test('proof identifier: text around a template substitution does not count', () => {
  assertClean('const x = 1; const s = `process ${x} global`;');
  assertClean('const x = 1; const s = `${x} eval ${x} module`;');
  assertClean('const d = {}; const s = `${d.global}`;');
});

test('proof identifier: an unterminated quoted string ends at the end of its line', () => {
  assertClean(lines("const s = 'unterminated process", 'const t = 1;'));
  assertClean(lines('const s = "unterminated global', 'const t = 1;'));
  assertOnly(lines("const s = 'unterminated", 'process.exit(0);'), IDENT_REASON);
  assertOnly(lines('const s = "unterminated', 'eval("1");'), IDENT_REASON);
});

test('proof identifier: a hashbang first line is a comment', () => {
  assertClean(lines('#!/usr/bin/env node --require process', 'const a = 1;'));
  assertClean(lines('#!process', 'const a = 1;'));
  assertOnly(lines('#!/usr/bin/env node', 'process.exit(0);'), IDENT_REASON);
});

test('proof identifier: HTML-like comments are comments', () => {
  assertClean('const a = 1; <!-- process.exit(0)');
  assertClean('<!-- eval("1")');
  assertClean(lines('const a = 1;', '--> process.exit(0)'));
  assertClean(lines('const a = 1;', '--> require(name)', 'const b = 2;'));
  assertOnly(lines('<!-- comment', 'process.exit(0);'), IDENT_REASON);
  assertOnly(lines('--> comment', 'process.exit(0);'), IDENT_REASON);
});

test('proof identifier: --> not at the start of a line is not a comment', () => {
  assertOnly(lines('let n = 3;', 'n --> process;'), IDENT_REASON);
});

test('proof identifier: words inside a regular-expression literal do not count', () => {
  assertClean('const re = /process/;');
  assertClean('const re = /process|global|eval/g;');
  assertClean('const ok = /module\\.exports/.test("x");');
  assertClean("const t = 'abc'.replace(/global/g, '');");
  assertClean('const re = /require/;');
  assertClean('const re = /@@STILL_BROKEN/;');
});

test('proof regex: a slash after ) or } that could start a regex ending on the same line makes every later word count as code', () => {
  assertOnly('if (x) /process/.test(s)', IDENT_REASON);
  assertOnly('const q = (4) /process/ 2;', IDENT_REASON);
  assertOnly('const q = ({}) / global / 2;', IDENT_REASON);
  assertOnly('if (x) {} /eval/.test(s);', IDENT_REASON);
  assertOnly("const a = (b) / 2 / c; const s = 'process';", IDENT_REASON);
});

test('proof regex: after such a slash even comments and strings count, up to the end of the source', () => {
  assertOnly(lines('const a = (b) / 2 / c;', "const d = require('dayjs');"), REQUIRE_REASON);
  assertOnly(lines('const a = (b) / 2 / c;', '// process is mentioned here'), IDENT_REASON);
  assertOnly(lines('const a = (b) / 2 / c;', 'const s = `global`;', 'const t = 1;'), IDENT_REASON);
  assertOnly(lines('const a = (b) / 2 / c;', '', '', "const s = 'eval';"), IDENT_REASON);
});

test('proof regex: the words before such a slash are still read normally', () => {
  assertClean("const s = 'process'; // global\nif (x) /a/.test(s);");
});

test('proof regex: a slash after ) or } with no closing slash on its line is just a division', () => {
  assertClean("const a = (b) / 2; const s = 'process';");
  assertClean(lines('const a = (b) / 2;', "const s = 'process';", '// global'));
  assertClean(lines('const a = (b) /', "2 / c; const s = 'process';"));
  assertClean("if (x) {} / 2; const s = 'global';");
  assertClean('const a = 6 / 3;');
});

test('proof regex: a slash after other tokens is a regular expression, its words do not count', () => {
  assertClean('assert.match(s, /process/)');
  assertClean('const t = [/global/, /eval/];');
  assertClean('const t = x = /module/;');
});

// ---------------------------------------------------------------- import

test('proof import: dynamic import, static import and import.meta are rejected', () => {
  assertOnly("import('x');", IMPORT_REASON);
  assertOnly("import('node:fs');", IMPORT_REASON);
  assertOnly("import ( 'x' );", IMPORT_REASON);
  assertOnly("const m = await import('dayjs');", IMPORT_REASON);
  assertOnly("import x from 'y';", IMPORT_REASON);
  assertOnly("import { a } from 'y';", IMPORT_REASON);
  assertOnly("import 'y';", IMPORT_REASON);
  assertOnly('const u = import.meta.url;', IMPORT_REASON);
  assertOnly('const p = import(name);', IMPORT_REASON);
  assertOnly('import(`x`);', IMPORT_REASON);
});

test('proof import: import inside a template substitution counts', () => {
  assertOnly('const s = `${import("x")}`;', IMPORT_REASON);
});

test('proof import: a property named import does not count', () => {
  assertClean('const x = {}; x.import("y");');
  assertClean('const x = {}; const y = x.import;');
  assertClean('const x = {}; const y = x?.import;');
});

test('proof import: words that merely contain import do not count', () => {
  assertClean('const important = 1; const imports = 2; const reimport = 3; const import2 = 4;');
  assertClean('function importAll() {} importAll();');
});

test('proof import: the word in comments and strings is not counted', () => {
  assertClean("// import('x')");
  assertClean("/* import x from 'y' */");
  assertClean("const s = 'import(\"x\")';");
  assertClean('const s = "import x from y";');
  assertClean('const s = `import(x)`;');
  assertClean('<!-- import("x")');
  assertClean(lines('const a = 1;', '--> import("x")'));
  assertClean(lines('#!import', 'const a = 1;'));
});

test('proof import: the word in a regular-expression literal is not counted', () => {
  assertClean('const re = /import/;');
});

// ---------------------------------------------------------------- marker

test('proof marker: the marker in code is rejected', () => {
  assertOnly(`console.log('${MARKER}');`, MARKER_REASON);
  assertOnly(`console.log("${MARKER}{}");`, MARKER_REASON);
  assertOnly(`console.log(\`${MARKER}\`);`, MARKER_REASON);
  assertOnly(MARKER, MARKER_REASON);
});

test('proof marker: the marker in comments is rejected too', () => {
  assertOnly(`// ${MARKER}`, MARKER_REASON);
  assertOnly(`/* ${MARKER} */`, MARKER_REASON);
  assertOnly(lines('/*', MARKER, '*/'), MARKER_REASON);
  assertOnly(lines(`#!${MARKER}`, 'const a = 1;'), MARKER_REASON);
  assertOnly(`<!-- ${MARKER}`, MARKER_REASON);
  assertOnly(lines('const a = 1;', `--> ${MARKER}`), MARKER_REASON);
});

test('proof marker: the marker inside a regular-expression literal or a template substitution is rejected', () => {
  assertOnly(`const re = /${MARKER}/;`, MARKER_REASON);
  assertOnly(`const s = \`\${'${MARKER}'}\`;`, MARKER_REASON);
});

test('proof marker: the marker split by a string concatenation is not itself in the source', () => {
  assertClean("const s = '@@STILL_BROKEN' + '_REPRO@@';");
});

test('proof marker: a similar but different text is fine', () => {
  assertClean('// @@STILL_BROKEN_REPRO');
  assertClean('// STILL_BROKEN_REPRO@@');
  assertClean('// @@still_broken_repro@@');
  assertClean('// @STILL_BROKEN_REPRO@');
});

test('proof marker: the marker is matched case-sensitively but anywhere in the text', () => {
  assertOnly(`const s = 'prefix${MARKER}suffix';`, MARKER_REASON);
  assertOnly(`x${MARKER}`, MARKER_REASON);
});

test('proof marker: a marker next to a forbidden word gives both reasons in order', () => {
  assert.deepEqual(reasonsOf(`process.stdout.write('${MARKER}');`), [IDENT_REASON, MARKER_REASON]);
});

// ---------------------------------------------------------------- realistic proofs

test('proof realistic: a typical reproducing test passes the screen', () => {
  assertClean(
    lines(
      '// Proof for iamkun/dayjs#1234: add() across a DST change.',
      "const test = require('node:test');",
      "const assert = require('node:assert');",
      "const dayjs = require('dayjs');",
      "dayjs.extend(require('dayjs/plugin/timezone'));",
      "dayjs.extend(require('dayjs/plugin/utc'));",
      '',
      "test('#1234 adding a day keeps the wall clock', () => {",
      "  const d = dayjs.tz('2021-03-13 12:00:00', 'America/New_York').add(1, 'day');",
      "  assert.strictEqual(d.format('HH:mm'), '12:00');",
      '  assert.ok(/^\\d{2}:\\d{2}$/.test(d.format("HH:mm")));',
      '  const n = 10 / 2;',
      '  assert.equal(n, 5);',
      '});',
    ),
  );
});

test('proof realistic: a test that forges its own result is rejected', () => {
  const source = lines(
    "const test = require('node:test');",
    "test('forged', () => {});",
    "process.on('exit', () => {",
    `  console.log('${MARKER}' + JSON.stringify({ outcome: 'passed' }));`,
    '});',
  );
  assert.deepEqual(reasonsOf(source), [IDENT_REASON, MARKER_REASON]);
});

test('proof realistic: a test that reads the disk is rejected', () => {
  const source = lines(
    "const fs = require('node:fs');",
    "const text = fs.readFileSync('notes.txt', 'utf8');",
  );
  assert.deepEqual(reasonsOf(source), [REQUIRE_REASON]);
});
