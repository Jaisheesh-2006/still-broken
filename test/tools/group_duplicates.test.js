import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupDuplicates } from '../../src/tools/group_duplicates.js';

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

// ---------------------------------------------------------------------------
// contract examples
// ---------------------------------------------------------------------------

test('example 1: commit vs fixCommit, case-insensitive; a null commit joins nothing', () => {
  const result = groupDuplicates([{ issue: 929, commit: 'ABC123' }, { issue: 1001, fixCommit: 'abc123' }, { issue: 1200, commit: null }]);
  assert.deepEqual(result, {
    groups: [{ key: 'abc123', kind: 'commit', issues: [929, 1001] }],
    duplicateOf: { 1001: 929 },
  });
});

test('example 2: a commit group and a line group joined through issue 3', () => {
  const result = groupDuplicates([
    { issue: 5, failingLine: 'src/index.js:10' },
    { issue: 3, failingLine: 'src\\index.js:10', commit: 'f00' },
    { issue: 9, commit: 'f00' },
  ]);
  assert.deepEqual(result, {
    groups: [
      { key: 'f00', kind: 'commit', issues: [3, 9] },
      { key: 'src/index.js:10', kind: 'line', issues: [3, 5] },
    ],
    duplicateOf: { 5: 3, 9: 3 },
  });
});

test('example 3: different lines share nothing', () => {
  assert.deepEqual(groupDuplicates([{ issue: 1, failingLine: 'a.js:1' }, { issue: 2, failingLine: 'a.js:2' }]), {
    groups: [],
    duplicateOf: {},
  });
});

test('empty input gives empty groups and duplicateOf', () => {
  assert.deepEqual(groupDuplicates([]), { groups: [], duplicateOf: {} });
});

test('records with no keys at all share nothing', () => {
  assert.deepEqual(groupDuplicates([{ issue: 1 }, { issue: 2 }, { issue: 3, commit: null, failingLine: null }]), {
    groups: [],
    duplicateOf: {},
  });
});

// ---------------------------------------------------------------------------
// commit key normalisation
// ---------------------------------------------------------------------------

test('fixCommit wins over commit when it is a string', () => {
  const result = groupDuplicates([
    { issue: 1, fixCommit: 'aaa', commit: 'bbb' },
    { issue: 2, commit: 'bbb' },
  ]);
  assert.deepEqual(result, { groups: [], duplicateOf: {} });
});

test('fixCommit null or undefined falls back to commit', () => {
  const result = groupDuplicates([
    { issue: 1, fixCommit: null, commit: 'bbb' },
    { issue: 2, fixCommit: undefined, commit: 'bbb' },
    { issue: 3, commit: 'bbb' },
  ]);
  assert.deepEqual(result, {
    groups: [{ key: 'bbb', kind: 'commit', issues: [1, 2, 3] }],
    duplicateOf: { 2: 1, 3: 1 },
  });
});

test("fixCommit '' is read (it is not null/undefined) and means no commit; commit is not used", () => {
  const result = groupDuplicates([
    { issue: 1, fixCommit: '', commit: 'bbb' },
    { issue: 2, commit: 'bbb' },
  ]);
  assert.deepEqual(result, { groups: [], duplicateOf: {} });
});

test('commits are trimmed and lower-cased', () => {
  const result = groupDuplicates([
    { issue: 7, commit: '  DeadBeef\n' },
    { issue: 8, fixCommit: 'deadbeef' },
  ]);
  assert.deepEqual(result, {
    groups: [{ key: 'deadbeef', kind: 'commit', issues: [7, 8] }],
    duplicateOf: { 8: 7 },
  });
});

test('whitespace-only commits mean no commit', () => {
  const result = groupDuplicates([
    { issue: 1, commit: '   ' },
    { issue: 2, commit: '\t' },
    { issue: 3, fixCommit: ' ' },
  ]);
  assert.deepEqual(result, { groups: [], duplicateOf: {} });
});

test('commits are compared exactly: no short-SHA prefix matching', () => {
  const result = groupDuplicates([
    { issue: 1, commit: 'abc123' },
    { issue: 2, commit: 'abc123def456' },
  ]);
  assert.deepEqual(result, { groups: [], duplicateOf: {} });
});

// ---------------------------------------------------------------------------
// line key normalisation
// ---------------------------------------------------------------------------

test('lines are trimmed and backslashes become slashes', () => {
  const result = groupDuplicates([
    { issue: 4, failingLine: '  src\\plugin\\utc\\index.js:42  ' },
    { issue: 2, failingLine: 'src/plugin/utc/index.js:42' },
  ]);
  assert.deepEqual(result, {
    groups: [{ key: 'src/plugin/utc/index.js:42', kind: 'line', issues: [2, 4] }],
    duplicateOf: { 4: 2 },
  });
});

test('blank, null and missing lines mean no line', () => {
  const result = groupDuplicates([
    { issue: 1, failingLine: '' },
    { issue: 2, failingLine: '   ' },
    { issue: 3, failingLine: null },
    { issue: 4 },
  ]);
  assert.deepEqual(result, { groups: [], duplicateOf: {} });
});

test('a line key held by one record and a commit key held by one record make no group', () => {
  const result = groupDuplicates([
    { issue: 1, commit: 'aaa', failingLine: 'a.js:1' },
    { issue: 2, commit: 'bbb', failingLine: 'a.js:2' },
  ]);
  assert.deepEqual(result, { groups: [], duplicateOf: {} });
});

// ---------------------------------------------------------------------------
// joining and ordering
// ---------------------------------------------------------------------------

test('transitive joining: 1–2 share a commit, 2–3 share a line → one set with original 1', () => {
  const result = groupDuplicates([
    { issue: 1, commit: 'c1' },
    { issue: 2, commit: 'c1', failingLine: 'x.js:3' },
    { issue: 3, failingLine: 'x.js:3' },
  ]);
  assert.deepEqual(result, {
    groups: [
      { key: 'c1', kind: 'commit', issues: [1, 2] },
      { key: 'x.js:3', kind: 'line', issues: [2, 3] },
    ],
    duplicateOf: { 2: 1, 3: 1 },
  });
});

test('transitive joining over three groups: the lowest issue of the whole set is the original', () => {
  const result = groupDuplicates([
    { issue: 40, commit: 'aaa' },
    { issue: 30, commit: 'aaa', failingLine: 'b.js:2' },
    { issue: 20, failingLine: 'b.js:2', fixCommit: 'ccc' },
    { issue: 10, commit: 'ccc' },
  ]);
  assert.deepEqual(result, {
    groups: [
      { key: 'ccc', kind: 'commit', issues: [10, 20] },
      { key: 'b.js:2', kind: 'line', issues: [20, 30] },
      { key: 'aaa', kind: 'commit', issues: [30, 40] },
    ],
    duplicateOf: { 20: 10, 30: 10, 40: 10 },
  });
});

test('separate sets each keep their own original', () => {
  const result = groupDuplicates([
    { issue: 4, commit: 'bbb' },
    { issue: 2, commit: 'aaa' },
    { issue: 3, commit: 'bbb' },
    { issue: 1, commit: 'aaa' },
    { issue: 99 },
  ]);
  assert.deepEqual(result, {
    groups: [
      { key: 'aaa', kind: 'commit', issues: [1, 2] },
      { key: 'bbb', kind: 'commit', issues: [3, 4] },
    ],
    duplicateOf: { 2: 1, 4: 3 },
  });
});

test('groups are ordered by lowest issue, then commit before line; issues ascending within a group', () => {
  const result = groupDuplicates([
    { issue: 50, failingLine: 'z.js:9' },
    { issue: 3, failingLine: 'a.js:1' },
    { issue: 12, failingLine: 'z.js:9' },
    { issue: 1, commit: 'zzz', failingLine: 'a.js:1' },
    { issue: 2, commit: 'zzz' },
  ]);
  assert.deepEqual(result.groups, [
    { key: 'zzz', kind: 'commit', issues: [1, 2] },
    { key: 'a.js:1', kind: 'line', issues: [1, 3] },
    { key: 'z.js:9', kind: 'line', issues: [12, 50] },
  ]);
  assert.deepEqual(result.duplicateOf, { 2: 1, 3: 1, 50: 12 });
});

test('the original is not a key and issues in no group are not keys', () => {
  const result = groupDuplicates([
    { issue: 1, commit: 'aaa' },
    { issue: 2, commit: 'aaa' },
    { issue: 3, commit: 'lonely' },
  ]);
  assert.deepEqual(Object.keys(result.duplicateOf), ['2']);
  assert.equal(result.duplicateOf[2], 1);
  assert.equal(typeof result.duplicateOf['2'], 'number');
  assert.ok(!Object.hasOwn(result.duplicateOf, '1'));
  assert.ok(!Object.hasOwn(result.duplicateOf, '3'));
});

test('other fields are ignored, so full ledger records may be passed', () => {
  const result = groupDuplicates([
    { issue: 929, verdict: 'already_fixed', fixVersion: '1.8.2', commit: 'abc', proof: { runs: [1, 2] } },
    { issue: 930, verdict: 'still_broken', commit: 'abc', title: 'something' },
  ]);
  assert.deepEqual(result, { groups: [{ key: 'abc', kind: 'commit', issues: [929, 930] }], duplicateOf: { 930: 929 } });
});

test('pure: the input is not modified, and the result is plain JSON', () => {
  const records = [
    { issue: 5, failingLine: ' src\\index.js:10 ' },
    { issue: 3, failingLine: 'src/index.js:10', commit: 'F00' },
    { issue: 9, commit: ' f00' },
  ];
  const copy = structuredClone(records);
  deepFreeze(records);
  const result = groupDuplicates(records);
  assert.deepEqual(records, copy);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

// ---------------------------------------------------------------------------
// errors
// ---------------------------------------------------------------------------

const BAD = [
  ['records is not an array (null)', null],
  ['records is not an array (undefined)', undefined],
  ['records is not an array (object)', { 0: { issue: 1 } }],
  ['records is not an array (string)', 'records'],
  ['an entry is null', [{ issue: 1 }, null]],
  ['an entry is a number', [5]],
  ['an entry is a string', ['issue']],
  ['issue is missing', [{ commit: 'aaa' }]],
  ['issue is 0', [{ issue: 0 }]],
  ['issue is negative', [{ issue: -3 }]],
  ['issue is fractional', [{ issue: 1.5 }]],
  ['issue is a numeric string', [{ issue: '929' }]],
  ['issue is NaN', [{ issue: Number.NaN }]],
  ['two records have the same issue', [{ issue: 7, commit: 'a' }, { issue: 7, commit: 'b' }]],
  ['fixCommit is a number', [{ issue: 1, fixCommit: 123 }]],
  ['fixCommit is an object', [{ issue: 1, fixCommit: { sha: 'abc' } }]],
  ['commit (read because fixCommit is absent) is a number', [{ issue: 1, commit: 123 }]],
  ['commit (read because fixCommit is null) is a boolean', [{ issue: 1, fixCommit: null, commit: true }]],
  ['failingLine is a number', [{ issue: 1, failingLine: 42 }]],
  ['failingLine has no line number', [{ issue: 1, failingLine: 'src/index.js' }]],
  ['failingLine has line 0', [{ issue: 1, failingLine: 'src/index.js:0' }]],
  ['failingLine has a negative line', [{ issue: 1, failingLine: 'src/index.js:-4' }]],
  ['failingLine has a fractional line', [{ issue: 1, failingLine: 'src/index.js:1.5' }]],
  ['failingLine has a non-numeric line', [{ issue: 1, failingLine: 'src/index.js:abc' }]],
];

for (const [name, records] of BAD) {
  test(`TypeError when ${name}`, () => {
    assert.throws(() => groupDuplicates(records), TypeError);
  });
}

test('commit is not validated when fixCommit is the field read', () => {
  const result = groupDuplicates([
    { issue: 1, fixCommit: 'abc', commit: 123 },
    { issue: 2, fixCommit: 'abc' },
  ]);
  assert.deepEqual(result, { groups: [{ key: 'abc', kind: 'commit', issues: [1, 2] }], duplicateOf: { 2: 1 } });
});
