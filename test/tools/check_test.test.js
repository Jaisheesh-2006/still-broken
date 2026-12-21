import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTest, checkFormatPlugin, checkProofSource, loadsCustomParseFormat, proofLiterals } from '../../src/tools/check_test.js';
import { runRepro } from '../../src/tools/run_repro.js';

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
    notFound: [],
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
    notFound: [31],
  });
});

test('example: one value from the issue and one not is no longer weak (#1180)', () => {
  const result = check('expected 30', [eq(30), eq(31)]);
  assert.deepEqual(result, {
    ok: true,
    reasons: [],
    checked: [{ method: 'equal', value: 30, found: true }, { method: 'equal', value: 31, found: false }],
    notFound: [31],
  });
});

test('example: a boolean expected value with no source is checked and not found', () => {
  const result = checkTest({
    issueText: 'x',
    assertions: [{ method: 'strictEqual', expected: true }],
  });
  assert.deepEqual(result, {
    ok: false,
    reasons: [NOT_IN_ISSUE, NONE_FROM_ISSUE],
    checked: [{ method: 'strictEqual', value: true, found: false }],
    notFound: [true],
  });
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
    notFound: [],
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

test('one found and one not found: ok, the missing one listed in notFound', () => {
  for (const assertions of [[eq('foo'), eq('bar')], [eq('bar'), eq('foo')]]) {
    const result = check('the result should be foo', assertions);
    assert.equal(result.ok, true);
    assert.deepEqual(result.reasons, []);
    assert.deepEqual(foundFlags(result), assertions.map((a) => a.expected === 'foo'));
    assert.deepEqual(result.notFound, ['bar']);
  }
});

test('notFound: the distinct missing values in order, strings and numbers kept apart', () => {
  const weak = check('nothing relevant', [eq('b'.repeat(3)), eq(7), eq([7, '7', 'aaa']), eq('bbb')]);
  assert.equal(weak.ok, false);
  assert.deepEqual(weak.notFound, ['bbb', 7, '7', 'aaa']);
  const ok = check('it says foo', [eq(['zz', 'foo', 'yy', 'zz'])]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.notFound, ['zz', 'yy']);
  assert.equal(ok.checked.length, 4, 'checked keeps the repeats');
});

test('notFound never holds a skipped value', () => {
  const result = check('it says foo', [eq('foo'), eq('absent', 'ok'), eq(99, 'match'), eq(false), eq(null), eq('  ')]);
  assert.deepEqual(result.notFound, [false], 'false is checked; the others are skipped');
  assert.equal(result.ok, true);
});

test('none found: both reasons, in the documented order, each once', () => {
  const result = check('nothing relevant', [eq('foo'), eq('bar'), eq(7)]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.reasons, [NOT_IN_ISSUE, NONE_FROM_ISSUE]);
  assert.deepEqual(foundFlags(result), [false, false, false]);
});

test('only skipped values: no_expected_from_issue and nothing checked', () => {
  const result = check('some text true null', [
    eq(true, 'ok'),
    eq(false, 'ok'),
    eq(null),
    eq(''),
    eq('   '),
    eq('\n\t '),
    eq('text', 'ok'),
  ]);
  assert.deepEqual(result, { ok: false, reasons: [NONE_FROM_ISSUE], checked: [], notFound: [] });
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
      { ok: false, reasons: [NONE_FROM_ISSUE], checked: [], notFound: [] },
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
  assert.deepEqual(values(result), [1, 'x', false, 'y', 2]);
  assert.deepEqual(foundFlags(result), [true, true, false, true, true]);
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
  assert.deepEqual(result.notFound, ['blue', 4]);
  assert.deepEqual(result.reasons, []);
  assert.equal(result.ok, true);
});

test('empty arrays and objects contribute no leaves', () => {
  assert.deepEqual(check('text', [eq([]), eq({})]), {
    ok: false,
    reasons: [NONE_FROM_ISSUE],
    checked: [],
    notFound: [],
  });
});

test('skipped leaves inside containers (null, blank strings) are dropped, booleans are kept', () => {
  const result = check('only abc', [eq([true, null, '', '  ', 'abc', false])]);
  assert.deepEqual(result.checked, [
    { method: 'equal', value: true, found: false },
    { method: 'equal', value: 'abc', found: true },
    { method: 'equal', value: false, found: false },
  ]);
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
  assert.deepEqual(result.reasons, []);
  assert.deepEqual(result.notFound, [31]);
});

// ---------------------------------------------------------------- true and false: the inputs come from the issue

const BOOL_ISSUE = 'dayjs("2018-04-01", "YYYY-MM-DD") and dayjs(1522540800) go wrong, expected true';
const HEAD = "const dayjs = require('dayjs');";

/** Where the method's name of the nth `assert.<method>(` stands in the source (line and column from 1). */
function positionOf(source, method = 'equal', nth = 0) {
  let at = -1;
  for (let i = 0; i <= nth; i += 1) at = source.indexOf(`assert.${method}(`, at + 1);
  assert.ok(at >= 0, `assert.${method}( number ${nth} in ${source}`);
  const before = source.slice(0, at + 'assert.'.length).split('\n');
  return { line: before.length, column: before.at(-1).length + 1 };
}

/** checkTest on one asserted boolean of the source's first assert.equal( call. */
function checkBoolean(source, expected = true, issueText = BOOL_ISSUE) {
  return checkTest({ issueText, source, assertions: [{ method: 'equal', expected, ...positionOf(source) }] });
}

/** The source lines hold one assert.equal( call; both true and false count as found (or not) there. */
function assertBoolean(found, source, issueText = BOOL_ISSUE) {
  for (const expected of [true, false]) {
    assert.deepEqual(checkBoolean(source, expected, issueText), {
      ok: found,
      reasons: found ? [] : [NOT_IN_ISSUE, NONE_FROM_ISSUE],
      checked: [{ method: 'equal', value: expected, found }],
      notFound: found ? [] : [expected],
    }, `expected ${expected} in:\n${source}`);
  }
}
const assertInputFound = (...source) => assertBoolean(true, source.join('\n'));
const assertInputMissing = (...source) => assertBoolean(false, source.join('\n'));

test('boolean example (#929): the input is in the issue, so true counts; with another input it does not', () => {
  const issueText = 'dayjs("2018-04-01", format, true) is invalid';
  const source = "assert.equal(dayjs('2018-04-01', 'YYYY-MM-DD', true).isValid(), true);";
  const assertions = [{ method: 'equal', expected: true, line: 1, column: 8 }];
  assert.deepEqual(checkTest({ issueText, source, assertions }), {
    ok: true, reasons: [], checked: [{ method: 'equal', value: true, found: true }], notFound: [],
  });
  assert.deepEqual(checkTest({ issueText, source: source.replace('2018-04-01', '2019-05-06'), assertions }), {
    ok: false,
    reasons: [NOT_IN_ISSUE, NONE_FROM_ISSUE],
    checked: [{ method: 'equal', value: true, found: false }],
    notFound: [true],
  });
});

test('boolean: found by a string, a number or a plain template in the asserted expression', () => {
  assertInputFound("assert.equal(dayjs('2018-04-01').isValid(), true);");
  assertInputFound('assert.equal(dayjs("2018-04-01").isValid(), true);');
  assertInputFound('assert.equal(dayjs(`2018-04-01`).isValid(), true);');
  assertInputFound('assert.equal(dayjs(1522540800).isValid(), true);');
  assertInputFound("assert.equal(dayjs('2019-05-06').isSame(dayjs('2018-04-01')), true);");
  assertInputFound("assert.equal([1].every(() => dayjs('2018-04-01').isValid()), true);");
});

test('boolean: inputs match by the same rules as expected values', () => {
  assertBoolean(true, "assert.equal(dayjs('2018-04-01T00:01:00.000Z').isValid(), true);", 'got 2018-04-01T00:01:00Z');
  assertBoolean(true, "assert.equal(dayjs('1  April   2018').isValid(), true);", 'got 1 April\n2018');
  assertBoolean(false, "assert.equal(dayjs('1 april 2018').isValid(), true);", 'got 1 April 2018');
  assertBoolean(true, 'assert.equal(dayjs().add(30).isValid(), true);', 'add 30 days');
  assertBoolean(false, 'assert.equal(dayjs().add(30).isValid(), true);', 'add 300 days in 2030');
});

test('boolean: found through a name bound to a literal, a chain of names, or a call holding the literal', () => {
  assertInputFound("const input = '2018-04-01';", 'assert.equal(dayjs(input).isValid(), true);');
  assertInputFound('const input = 1522540800;', 'assert.equal(dayjs(input).isValid(), true);');
  assertInputFound("const raw = '2018-04-01';", 'const input = raw;', 'const date = input;', 'assert.equal(dayjs(date).isValid(), true);');
  assertInputFound(HEAD, "const bad = dayjs('2018-04-01', 'YYYY-MM-DD', true);", 'assert.equal(bad.isValid(), true);');
  assertInputFound(HEAD, "const input = '2018-04-01';", "const format = 'YYYY-MM-DD';", 'const bad = dayjs(input, format, true);', 'const valid = bad.isValid();', 'assert.equal(valid, true);');
  assertInputFound(HEAD, "const dates = ['2018-04-01'].map((d) => dayjs(d));", 'assert.equal(dates.every((d) => d.isValid()), true);');
});

test('boolean: the value last assigned before the use counts', () => {
  assertInputFound("let input = '2019-05-06';", "input = '2018-04-01';", 'assert.equal(dayjs(input).isValid(), true);');
  assertInputFound("let input = '2018-04-01';", 'input = input.trim();', 'assert.equal(dayjs(input).isValid(), true);');
  assertInputMissing("let input = '2018-04-01';", "input = '2019-05-06';", 'assert.equal(dayjs(input).isValid(), true);');
  assertInputMissing("let input = '2019-05-06';", 'assert.equal(dayjs(input).isValid(), true);', "input = '2018-04-01';");
  assertInputMissing('let input;', 'assert.equal(dayjs(input).isValid(), true);', "input = '2018-04-01';");
});

const ASSERT_INPUT = '  assert.equal(dayjs(input).isValid(), true);';
const CALLBACK_CASES = [
  // [what, the array with the date in it, the callback's first parameter]
  ['a plain parameter', (date) => `['${date}', 'other']`, 'input'],
  ['an array pattern', (date) => `[['${date}', 1], ['other', 2]]`, '[input]'],
  ['an object pattern', (date) => `[{ input: '${date}' }]`, '{ input }'],
  ['a renaming object pattern', (date) => `[{ value: '${date}' }]`, '{ value: input }'],
];
for (const method of ['forEach', 'map']) {
  for (const [what, arrayOf, parameter] of CALLBACK_CASES) {
    for (const [kind, open] of [['an arrow', `(${parameter}) => {`], ['a function', `function (${parameter}) {`], ['a named function', `function each(${parameter}) {`]]) {
      test(`boolean: ${what} of ${kind} given to ${method} is followed to the array`, () => {
        const inline = (date) => [HEAD, `${arrayOf(date)}.${method}(${open}`, ASSERT_INPUT, '});'];
        const named = (date) => [HEAD, `const cases = ${arrayOf(date)};`, `cases.${method}(${open}`, ASSERT_INPUT, '});'];
        for (const build of [inline, named]) {
          assertInputFound(...build('2018-04-01'));
          assertInputMissing(...build('2019-05-06'));
        }
      });
    }
  }
}

test('boolean: other ways to a forEach or map array', () => {
  assertInputFound("['2018-04-01'].forEach(input => assert.equal(dayjs(input).isValid(), true));");
  assertInputFound("['2018-04-01'].forEach((input, index) => {", ASSERT_INPUT, '});');
  assertInputFound("const cases = ['2018-04-01', ''];", 'cases.filter(Boolean).forEach((input) => {', ASSERT_INPUT, '});');
  assertInputFound("const first = ['2018-04-01'];", 'const cases = first;', 'cases.forEach((input) => {', ASSERT_INPUT, '});');
  assertInputFound("['2018-04-01'].forEach((raw) => {", '  const date = dayjs(raw);', '  assert.equal(date.isValid(), true);', '});');
  assertInputFound("[['2018-04-01']].forEach((row) => {", '  row.map((input) => {', `  ${ASSERT_INPUT}`, '  });', '});');
});

test('boolean: not found when the only match is not an input', () => {
  // not in the issue at all
  assertInputMissing("assert.equal(dayjs('2019-05-06').isValid(), true);");
  assertInputMissing('assert.equal(dayjs(1522540801).isValid(), true);');
  assertInputMissing('assert.equal(dayjs().isValid(), true);');
  // a format string without a digit
  assertInputMissing("assert.equal(dayjs('2019-05-06', 'YYYY-MM-DD').isValid(), true);");
  assertInputMissing("const format = 'YYYY-MM-DD';", "assert.equal(dayjs('2019-05-06', format).isValid(), true);");
  // the module name in a require
  assertInputMissing(HEAD, "assert.equal(dayjs('2019-05-06').isValid(), true);");
  assertInputMissing("assert.equal(require('dayjs')('2019-05-06').isValid(), true);");
  // a comment
  assertInputMissing("assert.equal(dayjs(/* '2018-04-01' */ '2019-05-06').isValid(), true);");
  assertInputMissing('assert.equal(', "  // '2018-04-01'", "  dayjs('2019-05-06').isValid(),", '  true,', ');');
  assertInputMissing("// const input = '2018-04-01';", 'assert.equal(dayjs(input).isValid(), true);');
  // the expected side, and the message
  assertInputMissing("assert.equal(dayjs('2019-05-06').isValid(), '2018-04-01' !== '');");
  assertInputMissing("const expected = '2018-04-01';", "assert.equal(dayjs('2019-05-06').isValid(), Boolean(expected));");
  assertInputMissing("assert.equal(dayjs('2019-05-06').isValid(), true, '2018-04-01');");
  // a property name, even when a variable has the same name
  assertInputMissing("const input = '2018-04-01';", "const other = dayjs('2019-05-06');", 'assert.equal(other.input, true);');
  // another statement
  assertInputMissing("dayjs('2018-04-01');", "assert.equal(dayjs('2019-05-06').isValid(), true);");
});

test('boolean: the true in the issue, a blank string and a template with a substitution are not inputs', () => {
  assertBoolean(false, "assert.equal(dayjs('').isValid(), true);", 'it says true and false');
  assertBoolean(false, "assert.equal(dayjs('  ').isValid(), true);", 'some  text');
  assertInputMissing("assert.equal(dayjs(`2018-04-01${''}`).isValid(), true);");
});

test('boolean: a format string with a digit in it is an input', () => {
  assertBoolean(true, "assert.equal(dayjs('2019-05-06', 'YYYY-MM-DD 10').isValid(), true);", 'the format YYYY-MM-DD 10 fails');
});

test('boolean: a parameter of any other function cannot be followed', () => {
  assertInputMissing('function check(input) {', ASSERT_INPUT, '}', "check('2018-04-01');");
  assertInputMissing('const check = (input) => {', ASSERT_INPUT, '};', "check('2018-04-01');");
  assertInputMissing("['2018-04-01'].filter((input) => {", ASSERT_INPUT, '  return true;', '});');
  assertInputMissing("['2018-04-01'].forEach((date, input) => {", ASSERT_INPUT, '});');
});

test('boolean: an object key does not count as the variable of the same name', () => {
  assertInputMissing("const input = '2018-04-01';", "assert.equal(Boolean({ input: '2019-05-06' }), true);");
});

test('boolean: a forEach parameter hides a variable of the same name', () => {
  assertInputMissing("const input = '2018-04-01';", "['2019-05-06'].forEach((input) => {", ASSERT_INPUT, '});');
});

test('boolean: a parameter of any other function hides a variable of the same name', () => {
  assertInputMissing("const input = '2018-04-01';", 'function check(input) {', ASSERT_INPUT, '}', "check('2019-05-06');");
  assertInputMissing("const input = '2018-04-01';", 'const check = (input) => {', ASSERT_INPUT, '};', "check('2019-05-06');");
});

test('boolean: names that lead to each other end as not found', () => {
  assertInputMissing('let a = b;', 'let b = a;', 'a = b;', 'assert.equal(dayjs(a).isValid(), true);');
});

test('boolean: without a source, a line or a column it is not found', () => {
  const source = "assert.equal(dayjs('2018-04-01').isValid(), true);";
  const place = { line: 1, column: 8 };
  const notFound = {
    ok: false,
    reasons: [NOT_IN_ISSUE, NONE_FROM_ISSUE],
    checked: [{ method: 'equal', value: true, found: false }],
    notFound: [true],
  };
  const run = (extra, input) => checkTest({ issueText: BOOL_ISSUE, assertions: [{ method: 'equal', expected: true, ...extra }], ...input });
  assert.equal(run(place, { source }).ok, true, 'found when all three are given');
  assert.deepEqual(run(place, {}), notFound);
  assert.deepEqual(run(place, { source: undefined }), notFound);
  assert.deepEqual(run(place, { source: '' }), notFound);
  for (const extra of [{}, { line: 1 }, { column: 8 }, { line: null, column: null }, { line: 1, column: null }, { line: null, column: 8 }]) {
    assert.deepEqual(run(extra, { source }), notFound, JSON.stringify(extra));
  }
});

test('boolean: a position where no call stands is not found', () => {
  const source = lines("const input = '2018-04-01';", '', "// assert.equal('2018-04-01', true);", "const s = \"assert.equal('2018-04-01', true)\";", 'assert.equal(input, true);');
  const at = (line, column) => checkTest({ issueText: BOOL_ISSUE, source, assertions: [{ method: 'equal', expected: true, line, column }] }).ok;
  assert.equal(at(5, 8), true, 'the real call');
  for (const [line, column] of [[1, 7], [1, 15], [2, 1], [3, 11], [4, 19], [5, 9], [5, 14], [5, 500], [99, 8], [0, 8], [5, 0], [-1, -1]]) {
    assert.equal(at(line, column), false, `line ${line}, column ${column}`);
  }
});

test('boolean: line and column pick the call among several, also on one line', () => {
  const source = lines(
    "assert.equal(dayjs('2019-05-06').isValid(), true); assert.equal(dayjs('2018-04-01').isValid(), true);",
    "assert.equal(dayjs('2020-07-08').isValid(), false);",
  );
  const result = checkTest({
    issueText: BOOL_ISSUE,
    source,
    assertions: [
      { method: 'equal', expected: true, ...positionOf(source) },
      { method: 'equal', expected: true, ...positionOf(source, 'equal', 1) },
      { method: 'equal', expected: false, ...positionOf(source, 'equal', 2) },
    ],
  });
  assert.deepEqual(foundFlags(result), [false, true, false]);
  assert.deepEqual(result.notFound, [true, false]);
  assert.equal(result.ok, true, 'one found value is enough');
});

test('boolean: a destructured or renamed method, a call over several lines, and CRLF line ends', () => {
  const at = (source, line, column, method = 'equal') => checkTest({ issueText: BOOL_ISSUE, source, assertions: [{ method, expected: true, line, column }] }).ok;
  assert.equal(at("equal(dayjs('2018-04-01').isValid(), true);", 1, 1), true);
  assert.equal(at("  same(dayjs('2018-04-01').isValid(), true);", 1, 3, 'strictEqual'), true);
  const spread = ['assert', '  .equal(', "    dayjs('2018-04-01')", '      .isValid(),', '    true,', '  );'];
  assert.equal(at(spread.join('\n'), 2, 4), true);
  assert.equal(at(spread.join('\r\n'), 2, 4), true);
});

test('boolean: inside an array or an object each one is checked, mixed with other values', () => {
  const source = "assert.deepEqual([dayjs('2018-04-01').isValid(), 1], [true]);";
  const place = positionOf(source, 'deepEqual');
  const run = (expected, issueText) => checkTest({ issueText, source, assertions: [{ method: 'deepEqual', expected, ...place }] });
  const found = run([true, { ok: false, n: 30 }, 'zzz', null], `${BOOL_ISSUE} 30`);
  assert.deepEqual(found.checked, [
    { method: 'deepEqual', value: true, found: true },
    { method: 'deepEqual', value: false, found: true },
    { method: 'deepEqual', value: 30, found: true },
    { method: 'deepEqual', value: 'zzz', found: false },
  ]);
  assert.deepEqual(found.notFound, ['zzz']);
  assert.equal(found.ok, true);
  const missing = run({ a: [true, 31, true], b: false }, 'nothing here');
  assert.deepEqual(foundFlags(missing), [false, false, false, false]);
  assert.deepEqual(missing.notFound, [true, 31, false], 'distinct, in order');
  assert.deepEqual(missing.reasons, [NOT_IN_ISSUE, NONE_FROM_ISSUE]);
});

test('boolean: ok, match and doesNotMatch stay unchecked with a source', () => {
  for (const method of ['ok', 'match', 'doesNotMatch']) {
    const source = `assert.${method}(dayjs('2018-04-01').isValid());`;
    const result = checkTest({ issueText: BOOL_ISSUE, source, assertions: [{ method, expected: true, ...positionOf(source, method) }] });
    assert.deepEqual(result, { ok: false, reasons: [NONE_FROM_ISSUE], checked: [], notFound: [] }, method);
  }
});

test('strings and numbers do not use the source: their inputs being in the issue does not help', () => {
  const source = "assert.equal(dayjs('2018-04-01').date(), 31);";
  const place = positionOf(source);
  for (const expected of [31, 'made up']) {
    const result = checkTest({ issueText: BOOL_ISSUE, source, assertions: [{ method: 'equal', expected, ...place }] });
    assert.deepEqual(result.notFound, [expected]);
  }
});

test('throws TypeError when source is given and is not a string', () => {
  for (const source of [null, 42, {}, ['x'], true, Buffer.from('x')]) {
    assert.throws(() => checkTest({ issueText: 'x', assertions: [], source }), TypeError, String(source));
  }
});

test('the source is read, never run', () => {
  const source = "globalThis.nightshiftRan = true;\nassert.equal(dayjs('2018-04-01').isValid(), true);";
  assert.equal(checkBoolean(source).ok, true);
  assert.equal(globalThis.nightshiftRan, undefined);
});

// ---------------------------------------------------------------- end to end with run_repro

test('end to end: a proof run by runRepro, its assertions and source given to checkTest', async (t) => {
  const fixtures = fileURLToPath(new URL('../fixtures/run_repro/', import.meta.url));
  const root = await mkdtemp(path.join(os.tmpdir(), 'check test '));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(fixtures, 'dayjs-1.2.3'), path.join(root, 'node_modules', 'dayjs'), { recursive: true });
  const testFile = path.join(fixtures, 'tests', 'boolean_inputs.test.cjs');
  const source = readFileSync(testFile, 'utf8');
  const run = await runRepro({ testFile, versionDir: root, expectedVersion: '1.2.3', tmpDir: root });
  assert.equal(run.outcome, 'passed', JSON.stringify(run.failures));
  assert.deepEqual(run.assertions.map((a) => a.expected), [true, true, false]);

  const given = checkTest({ issueText: 'dayjs("2018-04-01") is invalid', assertions: run.assertions, source });
  assert.deepEqual(foundFlags(given), [true, true, false], 'the forEach dates are in the issue, the last input is not');
  assert.equal(given.ok, true);
  assert.deepEqual(given.notFound, [false]);

  const without = checkTest({ issueText: 'dayjs is wrong about dates', assertions: run.assertions, source });
  assert.deepEqual(foundFlags(without), [false, false, false]);
  assert.deepEqual(without.reasons, [NOT_IN_ISSUE, NONE_FROM_ISSUE]);
  assert.deepEqual(without.notFound, [true, false]);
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
    'dayjs/locale/de',
    'dayjs/locale/la',
    'dayjs/locale/zh-cn',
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
    'dayjs/locale',
    'dayjs/locale/',
    'dayjs/locale/../index',
    'dayjs/locale/a/b',
    'dayjs/locale/de.js',
    'dayjs/locale/DE',
    'dayjs/locale/zh_cn',
    'dayjs/locale/de ',
    'dayjs/plugin/../locale/de',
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

// ================================================================ checkFormatPlugin

const MISSING_PLUGIN = 'missing_plugin:customParseFormat';
const DAYJS = "const dayjs = require('dayjs');";
const PLUGIN = "dayjs.extend(require('dayjs/plugin/customParseFormat'));";

/** The source, after `const dayjs = require('dayjs');`, parses with a format and lacks the plugin. */
function assertFlagged(...source) {
  const text = lines(DAYJS, ...source);
  assert.deepEqual(checkFormatPlugin(text), { ok: false, reasons: [MISSING_PLUGIN] }, text);
}

function assertNotFlagged(...source) {
  const text = lines(DAYJS, ...source);
  assert.deepEqual(checkFormatPlugin(text), { ok: true, reasons: [] }, text);
}

test('format plugin: the contract examples', () => {
  const flagged = { ok: false, reasons: [MISSING_PLUGIN] };
  assert.deepEqual(checkFormatPlugin("const dayjs = require('dayjs');\ndayjs('230701', 'YYMMDD');"), flagged);
  assert.deepEqual(
    checkFormatPlugin("const dayjs = require('dayjs');\ndayjs.extend(require('dayjs/plugin/customParseFormat'));\ndayjs('230701', 'YYMMDD');"),
    { ok: true, reasons: [] },
  );
  assert.deepEqual(checkFormatPlugin("const formats = ['h:mm A', 'YYYY'];\ndayjs('3:03 PM', formats);"), flagged);
  assert.deepEqual(checkFormatPlugin("dayjs.tz('2020-01-01', 'America/New_York');"), { ok: true, reasons: [] });
});

test('format plugin: throws TypeError when source is not a string', () => {
  for (const source of [undefined, null, 42, {}, ['x'], true]) {
    assert.throws(() => checkFormatPlugin(source), TypeError, String(source));
  }
});

test('format plugin: an empty source and a source without dayjs calls are ok', () => {
  assert.deepEqual(checkFormatPlugin(''), { ok: true, reasons: [] });
  assertNotFlagged("moment('230701', 'YYMMDD');");
});

test('format plugin: a plain string or a template written in the call is flagged', () => {
  assertFlagged("dayjs('230701', 'YYMMDD');");
  assertFlagged('dayjs("230701", "YYMMDD");');
  assertFlagged("dayjs('230701', `YYMMDD`);");
  assertFlagged("dayjs('230701', 'YYMMDD', true);");
  assertFlagged("dayjs('230701', 'YYMMDD', 'de', true);");
  assertFlagged("test('x', () => { assert.equal(dayjs('230701', 'YYMMDD').isValid(), true); });");
});

test('format plugin: an inline array holding at least one format is flagged, with none it is not', () => {
  assertFlagged("dayjs('3:03 PM', ['h:mm A', 'YYYY']);");
  assertFlagged("dayjs('3:03 PM', ['UTC', 'YYYY']);");
  assertFlagged("dayjs('3:03 PM', [`h:mm A`]);");
  assertNotFlagged("dayjs('3:03 PM', ['UTC', 'America/New_York']);");
  assertNotFlagged("dayjs('3:03 PM', []);");
});

test('format plugin: a name bound to a string, a template or an array is flagged', () => {
  assertFlagged("const format = 'YYYY-MM-DD';", "dayjs('2020-01-01', format);");
  assertFlagged("let format = `YYYY-MM-DD`;", "dayjs('2020-01-01', format);");
  assertFlagged("const formats = ['h:mm A', 'YYYY'];", "dayjs('3:03 PM', formats);");
  assertFlagged('const formats = [', "  'h:mm A',", "  'YYYY',", '];', "dayjs('3:03 PM', formats);");
  assertNotFlagged("const zone = 'America/New_York';", "dayjs('2020-01-01', zone);");
});

test('format plugin: dayjs.utc parses the same way', () => {
  assertFlagged("dayjs.extend(require('dayjs/plugin/utc'));", "dayjs.utc('230701', 'YYMMDD');");
  assertFlagged("const format = 'YYMMDD';", "dayjs.utc('230701', format, true);");
  assertNotFlagged(PLUGIN, "dayjs.utc('230701', 'YYMMDD');");
});

test('format plugin: another name assigned require(dayjs) counts as dayjs', () => {
  const flagged = { ok: false, reasons: [MISSING_PLUGIN] };
  assert.deepEqual(checkFormatPlugin("const d = require('dayjs');\nd('230701', 'YYMMDD');"), flagged);
  assert.deepEqual(checkFormatPlugin('const lib = require("dayjs");\nlib.utc(\'230701\', \'YYMMDD\');'), flagged);
  assert.deepEqual(checkFormatPlugin("let d;\nd = require('dayjs');\nd('230701', 'YYMMDD');"), flagged);
  assert.deepEqual(checkFormatPlugin("const d = require('dayjs/plugin/utc');\nd('230701', 'YYMMDD');"), { ok: true, reasons: [] });
});

test('format plugin: the plugin required in code is enough; in a comment or a string it is not', () => {
  assertNotFlagged(PLUGIN, "dayjs('230701', 'YYMMDD');");
  assertNotFlagged('const customParseFormat = require("dayjs/plugin/customParseFormat");', 'dayjs.extend(customParseFormat);', "dayjs('230701', 'YYMMDD');");
  assertFlagged(`// ${PLUGIN}`, "dayjs('230701', 'YYMMDD');");
  assertFlagged(`/* ${PLUGIN} */`, "dayjs('230701', 'YYMMDD');");
  assertFlagged('const note = "require(\'dayjs/plugin/customParseFormat\')";', "dayjs('230701', 'YYMMDD');");
  assertFlagged("dayjs.extend(require('dayjs/plugin/utc'));", "dayjs('230701', 'YYMMDD');");
});

test('format plugin: a time zone, dayjs.tz and every other method are not flagged', () => {
  assertNotFlagged("dayjs.tz('2020-01-01', 'America/New_York');");
  assertNotFlagged("dayjs('2020-01-01', 'America/New_York');");
  for (const zone of ['UTC', 'MST', 'Asia/Shanghai', 'Europe/London', 'Etc/GMT+5']) assertNotFlagged(`dayjs('2020-01-01', '${zone}');`);
  assertNotFlagged("dayjs.duration(1, 'M');");
  assertNotFlagged("dayjs('2020-01-01').format('YYYY-MM-DD');");
  assertNotFlagged("dayjs('2020-01-01').diff('2019-01-01', 'M');");
});

test('format plugin: an unknown second argument is not flagged', () => {
  assertNotFlagged("function parse(format) { return dayjs('230701', format); }", "parse('YYMMDD');");
  assertNotFlagged("const parse = (input, format) => dayjs(input, format);", "parse('230701', 'YYMMDD');");
  assertNotFlagged("[['230701', 'YYMMDD']].forEach(([input, format]) => dayjs(input, format));");
  assertNotFlagged("const { format } = { format: 'YYMMDD' };", "dayjs('230701', format);");
  assertNotFlagged("dayjs('230701', 'YY' + 'MMDD');");
  assertNotFlagged("const year = 'YY';", "dayjs('230701', `${year}MMDD`);");
  assertNotFlagged("dayjs('230701', { format: 'YYMMDD' });");
  assertNotFlagged("dayjs('230701', null);");
  assertNotFlagged("dayjs('230701', undefined);");
  assertNotFlagged("dayjs('230701', neverAssigned);");
});

test('format plugin: a call with one argument or none is not flagged', () => {
  assertNotFlagged('dayjs();');
  assertNotFlagged("dayjs('YYYY');");
  assertNotFlagged("dayjs('a, YYYY');");
  assertNotFlagged("dayjs.utc('YYYY');");
});

test('format plugin: calls inside comments and strings are not flagged', () => {
  assertNotFlagged("// dayjs('230701', 'YYMMDD')");
  assertNotFlagged("/* dayjs('230701', 'YYMMDD') */");
  assertNotFlagged(lines('/*', " dayjs('230701', 'YYMMDD')", '*/'));
  assertNotFlagged('const s = "dayjs(\'230701\', \'YYMMDD\')";');
  assertNotFlagged("test('dayjs(\"230701\", \"YYMMDD\") is valid', () => {});");
  assertNotFlagged("const s = `dayjs('230701', 'YYMMDD')`;");
});

test('format plugin: nested calls, brackets and commas in the first argument do not hide the second', () => {
  assertFlagged("dayjs(['23', '07', '01'].join(','), 'YY,MM,DD');");
  assertFlagged("dayjs(pad(23, 7), 'YYMM');");
  assertFlagged("dayjs('23,07', 'YY,MM');");
  assertFlagged("dayjs({ y: 1, m: 2 }, 'YYYY');");
  assertFlagged("dayjs(dayjs('2020-01-01').format('YYYY'), 'YYYY');");
  assertFlagged("dayjs('230701' /* a, b) */, 'YYMMDD');");
  assertFlagged('dayjs(', "  '230701',", "  'YYMMDD',", ');');
  assertNotFlagged("dayjs(pad('230701', 'YYMMDD'));");
  assertNotFlagged("dayjs(['230701', 'YYMMDD']);");
});

test('format plugin: every documented token makes a format string', () => {
  for (const f of ['Y', 'YY', 'M', 'D', 'H', 'S', 'X', 'L', 'LT', 'hh', 'mm', 'ss', 'h', 'k', 'm', 's', 'x', 'h:m', 'DD.MM.YYYY']) {
    assertFlagged(`dayjs('1', '${f}');`);
  }
});

test('format plugin: a string without a token, or with tokens only in [escaped] text, is not a format', () => {
  for (const f of ['', 'en', 'de', 'hello', '-', '[YYYY]', '[D] [M]']) assertNotFlagged(`dayjs('1', '${f}');`);
  assertFlagged("dayjs('at 2020', '[at] YYYY');");
});

test('format plugin: several bad calls give the reason once, one bad call among good ones is enough', () => {
  assertFlagged("dayjs('230701', 'YYMMDD');", "dayjs('1', 'M');", "dayjs.utc('1', 'D');");
  assertFlagged("dayjs('2020-01-01');", "dayjs('2020-01-01', 'UTC');", "dayjs('1', 'M');");
});

// ================================================================ loadsCustomParseFormat

test('loadsCustomParseFormat: true when code requires the plugin', () => {
  for (const source of [
    "dayjs.extend(require('dayjs/plugin/customParseFormat'));",
    'const customParseFormat = require("dayjs/plugin/customParseFormat");',
    lines(DAYJS, "// a comment first", PLUGIN, "dayjs('230701', 'YYMMDD');"),
  ]) assert.equal(loadsCustomParseFormat(source), true, source);
});

test('loadsCustomParseFormat: false when it is not loaded, only named in a comment or a string, or another plugin', () => {
  for (const source of [
    '',
    DAYJS,
    "// require('dayjs/plugin/customParseFormat')\ndayjs('2020-01-01');",
    `/* ${PLUGIN} */`,
    'const note = "require(\'dayjs/plugin/customParseFormat\')";',
    "const note = `require('dayjs/plugin/customParseFormat')`;",
    "const name = 'dayjs/plugin/customParseFormat';",
    'const customParseFormat = 1;',
    "dayjs.extend(require('dayjs/plugin/utc'));",
    "dayjs.extend(require('dayjs/plugin/advancedFormat'));",
  ]) assert.equal(loadsCustomParseFormat(source), false, source);
});

test('loadsCustomParseFormat: throws TypeError when source is not a string', () => {
  for (const source of [undefined, null, 42, {}, ['x'], true]) {
    assert.throws(() => loadsCustomParseFormat(source), TypeError, String(source));
  }
});

// ================================================================ proofLiterals

test('proofLiterals: the contract example', () => {
  const source = "const utc = require('dayjs/plugin/utc');\ntest('parses 2020', () => { assert.equal(dayjs.utc('2020-01-01').year(), 2020); });";
  assert.deepEqual(proofLiterals(source), { plugins: ['utc'], inputs: ['2020-01-01'] });
});

test('proofLiterals: plugins and inputs are distinct and sorted', () => {
  const source = [
    "const utc = require('dayjs/plugin/utc');",
    'const parse = require("dayjs/plugin/customParseFormat");',
    "dayjs.extend(require('dayjs/plugin/utc'));",
    "const a = ['2021-05-05', '0001-01-01', \"2021-05-05\"];",
  ].join('\n');
  assert.deepEqual(proofLiterals(source), { plugins: ['customParseFormat', 'utc'], inputs: ['0001-01-01', '2021-05-05'] });
});

test('proofLiterals: only require(dayjs/plugin/<name>) names a plugin', () => {
  const source = [
    "const dayjs = require('dayjs');",
    "const test = require('node:test');",
    "require('dayjs/locale/de');",
    "const name = 'dayjs/plugin/utc';",
  ].join('\n');
  assert.deepEqual(proofLiterals(source), { plugins: [], inputs: [] });
});

test('proofLiterals: comments do not count', () => {
  const source = "// require('dayjs/plugin/utc') '2020-01-01'\n/* require('dayjs/plugin/timezone'); '2021-01-01' */\ndayjs('2022-02-02');";
  assert.deepEqual(proofLiterals(source), { plugins: [], inputs: ['2022-02-02'] });
});

test('proofLiterals: an input holds a digit and is 1 to 40 characters long', () => {
  const longest = '1'.repeat(40);
  const source = `f('YYYY-MM-DD', 'en', '', '5', '${longest}', '${'2'.repeat(41)}');`;
  assert.deepEqual(proofLiterals(source).inputs, [longest, '5']);
});

test('proofLiterals: the titles of test, it and describe are no inputs, nor is a require name with a digit', () => {
  const source = [
    "require('dayjs/plugin/iso8601x');",
    "describe('group 1', () => {",
    "  it('case 2', () => { dayjs('2020-02-02'); });",
    "  test(\"case 3\", () => { dayjs('2020-03-03'); });",
    '});',
  ].join('\n');
  assert.deepEqual(proofLiterals(source), { plugins: ['iso8601x'], inputs: ['2020-02-02', '2020-03-03'] });
});

test('proofLiterals: an empty source has nothing', () => {
  assert.deepEqual(proofLiterals(''), { plugins: [], inputs: [] });
});

test('proofLiterals: throws TypeError when source is not a string', () => {
  for (const source of [undefined, null, 42, {}, ['x'], true]) assert.throws(() => proofLiterals(source), TypeError, String(source));
});

test('format plugin: the real proofs/929.test.cjs loads the plugin and is ok', () => {
  const source = readFileSync(new URL('../../proofs/929.test.cjs', import.meta.url), 'utf8');
  assert.deepEqual(checkFormatPlugin(source), { ok: true, reasons: [] });
});
