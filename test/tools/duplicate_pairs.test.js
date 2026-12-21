// Black-box tests of src/tools/duplicate_pairs.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_PAIRS_PER_ISSUE, duplicatePairs, firstOriginal } from '../../src/tools/duplicate_pairs.js';

const CPF = 'customParseFormat';
const side = (issue, extra = {}) => ({ issue, links: [], plugins: [], inputs: [], namesParseFormat: false, ...extra });
const pairs = (newer, older, extra = {}) => duplicatePairs({ newer, older, ...extra });
const numbers = (list) => list.map((p) => [p.newer, p.older]);

test('MAX_PAIRS_PER_ISSUE is 3', () => assert.equal(MAX_PAIRS_PER_ISSUE, 3));

test('the contract example: #1237 and #596, linked and with a shared input', () => {
  assert.deepEqual(pairs(
    [side(1237, { plugins: [CPF], inputs: ['0000-01-01', '0001-01-01'] })],
    [side(596, { links: [1237], inputs: ['0001-01-01'] })],
  ), [{ newer: 1237, older: 596, linked: true, shared: ['0001-01-01'] }]);
});

test('a link counts in either direction, with nothing else in common', () => {
  const expected = [{ newer: 9, older: 5, linked: true, shared: [] }];
  assert.deepEqual(pairs([side(9, { links: [5] })], [side(5, { plugins: ['utc'] })]), expected);
  assert.deepEqual(pairs([side(9)], [side(5, { links: [9], plugins: ['utc'] })]), expected);
});

test('a link to a third issue links nothing', () => {
  assert.deepEqual(pairs([side(9, { links: [7] })], [side(5, { links: [7] })]), []);
});

test('without a link both are needed: the same plugins and a shared input', () => {
  const utc = { plugins: ['utc'], inputs: ['a1', 'b2'] };
  assert.deepEqual(pairs([side(9, utc)], [side(5, { plugins: ['utc'], inputs: ['b2', 'a1', 'c3'] })]), [
    { newer: 9, older: 5, linked: false, shared: ['a1', 'b2'] },
  ]);
  assert.deepEqual(pairs([side(9, utc)], [side(5, { plugins: ['utc'], inputs: ['c3'] })]), [], 'no shared input');
  assert.deepEqual(pairs([side(9, utc)], [side(5, { inputs: ['a1'] })]), [], 'other plugins');
  assert.deepEqual(pairs([side(9, utc)], [side(5, { plugins: ['timezone', 'utc'], inputs: ['a1'] })]), [], 'one plugin more');
});

test('customParseFormat is left out on either side when that issue does not name it', () => {
  const loads = (named) => ({ plugins: [CPF], inputs: ['a1'], namesParseFormat: named });
  const bare = { inputs: ['a1'] };
  const proposed = (newer, older) => pairs([side(9, newer)], [side(5, older)]).length;
  assert.equal(proposed(loads(false), bare), 1, 'newer loads it unnamed');
  assert.equal(proposed(bare, loads(false)), 1, 'older loads it unnamed');
  assert.equal(proposed(loads(false), loads(false)), 1);
  assert.equal(proposed(loads(true), loads(true)), 1);
  assert.equal(proposed(loads(true), bare), 0, 'newer names it');
  assert.equal(proposed(bare, loads(true)), 0, 'older names it');
  assert.equal(proposed(loads(true), loads(false)), 0);
});

test('another plugin than customParseFormat is never left out', () => {
  assert.deepEqual(pairs([side(9, { plugins: [CPF, 'utc'], inputs: ['a1'] })], [side(5, { inputs: ['a1'] })]), []);
});

test('the older issue has the lower number; an issue is never paired with itself', () => {
  const both = [side(5, { links: [9], inputs: ['a1'] }), side(9, { links: [5], inputs: ['a1'] })];
  assert.deepEqual(numbers(pairs(both, both)), [[9, 5]]);
  assert.deepEqual(pairs([side(5, { links: [9] })], [side(9)]), []);
});

test('order: linked first, then more shared inputs, then the lower number; newer ascending', () => {
  const inputs = ['a1', 'b2', 'c3'];
  const older = [
    side(4, { inputs: ['a1'] }), side(3, { inputs: ['a1'] }), side(5, { inputs: ['a1', 'b2'] }), side(6, { links: [20], plugins: ['utc'] }),
  ];
  const out = pairs([side(30, { inputs }), side(20, { inputs })], older, { maxPerIssue: 10 });
  assert.deepEqual(numbers(out), [[20, 6], [20, 5], [20, 3], [20, 4], [30, 5], [30, 3], [30, 4]]);
});

test('at most three older issues per newer one by default, the best ones; maxPerIssue changes it', () => {
  const older = [1, 2, 3, 4].map((n) => side(n, { inputs: ['a1'] })).concat(side(8, { links: [9] }));
  const newer = [side(9, { inputs: ['a1'] }), side(10, { inputs: ['a1'] })];
  assert.deepEqual(numbers(pairs(newer, older)), [[9, 8], [9, 1], [9, 2], [10, 1], [10, 2], [10, 3]]);
  assert.deepEqual(numbers(pairs(newer, older, { maxPerIssue: 1 })), [[9, 8], [10, 1]]);
});

test('no pair twice, and empty lists give none', () => {
  const twice = [side(5, { inputs: ['a1'] }), side(5, { inputs: ['a1'] })];
  assert.deepEqual(numbers(pairs([side(9, { inputs: ['a1'] })], twice)), [[9, 5]]);
  assert.deepEqual(pairs([], []), []);
});

test('pure: the input is left alone', () => {
  const input = { newer: [side(9, { inputs: ['b2', 'a1'], links: [5] })], older: [side(5, { inputs: ['b2', 'a1'] })] };
  const copy = structuredClone(input);
  duplicatePairs(input);
  assert.deepEqual(input, copy);
});

test('a malformed list or maxPerIssue is a TypeError', () => {
  const good = side(9);
  for (const bad of [
    undefined, null, 'x', {}, [null], [5],
    [side(0)], [side('9')], [side(1.5)], [side(9, { links: '5' })], [side(9, { plugins: null })], [side(9, { inputs: undefined })],
  ]) {
    assert.throws(() => pairs(bad, [good]), TypeError, `newer ${JSON.stringify(bad)}`);
    assert.throws(() => pairs([good], bad), TypeError, `older ${JSON.stringify(bad)}`);
  }
  for (const maxPerIssue of [0, -1, 1.5, '3', null, Number.NaN]) {
    assert.throws(() => pairs([good], [good], { maxPerIssue }), TypeError, String(maxPerIssue));
  }
});

// ---------- firstOriginal ----------

test('firstOriginal: follows the marks to the first original', () => {
  assert.equal(firstOriginal(9, { 9: 5, 5: 2 }), 2);
  assert.equal(firstOriginal(5, { 9: 5, 5: 2 }), 2);
  assert.equal(firstOriginal(2, { 9: 5, 5: 2 }), 2, 'nobody\'s duplicate');
  assert.equal(firstOriginal(7, {}), 7);
});

test('firstOriginal: a loop ends at its lowest number, from inside or outside it', () => {
  const loop = { 9: 5, 5: 7, 7: 9 };
  for (const issue of [5, 7, 9]) assert.equal(firstOriginal(issue, loop), 5);
  assert.equal(firstOriginal(12, { ...loop, 12: 9 }), 5);
  assert.equal(firstOriginal(5, { 5: 5 }), 5);
});

test('firstOriginal: a mark leading into a loop is not itself in it, even with a lower number', () => {
  assert.equal(firstOriginal(2, { 2: 9, 9: 5, 5: 9 }), 5);
});

test('firstOriginal: bad input is a TypeError', () => {
  for (const issue of [0, -1, 1.5, '9', null, undefined]) assert.throws(() => firstOriginal(issue, {}), TypeError, String(issue));
  for (const marks of [null, undefined, 'x', 5]) assert.throws(() => firstOriginal(9, marks), TypeError, String(marks));
});
