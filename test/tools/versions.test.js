import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isVersion, compareVersions, sortVersions, versionAt } from '../../src/tools/versions.js';

test('isVersion accepts plain MAJOR.MINOR.PATCH strings', () => {
  for (const v of ['1.8.28', '0.0.1', '10.0.0', '0.0.0', '1.10.100', '123456.0.7']) {
    assert.equal(isVersion(v), true, v);
  }
});

test('isVersion rejects everything that is not a plain stable version', () => {
  const bad = [
    'v1.8.28',
    '1.8',
    '1',
    '1.8.28.1',
    '1.8.28-beta.1',
    '1.8.28+b',
    ' 1.8.28',
    '1.8.28 ',
    '1.8.28\n',
    '01.2.3',
    '1.02.3',
    '1.2.03',
    '00.0.0',
    '--foo',
    'latest',
    '',
    '1.x.3',
    '1..3',
    '.1.2',
    '1.2.',
    '-1.2.3',
    '1.2.-3',
    '1.2.3a',
    '１.２.３',
    1.8,
    1,
    null,
    undefined,
    {},
    [],
    ['1.8.28'],
    true,
  ];
  for (const v of bad) {
    assert.equal(isVersion(v), false, `isVersion(${JSON.stringify(v)})`);
  }
});

test('compareVersions compares numerically, part by part', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.8.28', '1.8.28'), 0);
  assert.equal(compareVersions('1.8.2', '1.8.10'), -1);
});

test('compareVersions looks at major first, then minor, then patch', () => {
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('1.99.99', '2.0.0'), -1);
  assert.equal(compareVersions('1.2.0', '1.1.99'), 1);
  assert.equal(compareVersions('1.1.99', '1.2.0'), -1);
  assert.equal(compareVersions('1.2.4', '1.2.3'), 1);
  assert.equal(compareVersions('1.2.3', '1.2.4'), -1);
  assert.equal(compareVersions('0.0.0', '0.0.0'), 0);
  assert.equal(compareVersions('10.0.0', '9.0.0'), 1);
});

test('compareVersions is antisymmetric', () => {
  const samples = ['0.0.1', '1.8.2', '1.8.10', '1.9.0', '1.10.0', '2.0.0'];
  for (const a of samples) {
    for (const b of samples) {
      assert.equal(compareVersions(a, b), -compareVersions(b, a) || 0, `${a} vs ${b}`);
    }
  }
});

test('compareVersions throws TypeError when either argument is not a version', () => {
  assert.throws(() => compareVersions('latest', '1.0.0'), TypeError);
  assert.throws(() => compareVersions('1.0.0', 'latest'), TypeError);
  assert.throws(() => compareVersions('1.8', '1.8.0'), TypeError);
  assert.throws(() => compareVersions('1.8.0', 'v1.8.0'), TypeError);
  assert.throws(() => compareVersions(null, '1.0.0'), TypeError);
  assert.throws(() => compareVersions('1.0.0', undefined), TypeError);
  assert.throws(() => compareVersions(1.8, '1.8.0'), TypeError);
  assert.throws(() => compareVersions('1.0.0-beta.1', '1.0.0'), TypeError);
  assert.throws(() => compareVersions(), TypeError);
});

test('sortVersions drops non-versions and duplicates and sorts ascending', () => {
  assert.deepEqual(sortVersions(['1.10.0', 'x', '1.9.0', '1.9.0']), ['1.9.0', '1.10.0']);
});

test('sortVersions sorts numerically, not alphabetically', () => {
  assert.deepEqual(
    sortVersions(['1.8.10', '1.8.9', '1.8.2', '0.9.0', '10.0.0', '2.0.0']),
    ['0.9.0', '1.8.2', '1.8.9', '1.8.10', '2.0.0', '10.0.0'],
  );
});

test('sortVersions ignores prerelease strings, numbers and other junk entries', () => {
  const list = ['1.2.3-beta.1', 1.5, null, undefined, {}, ['1.0.0'], 'v1.0.0', '', '01.0.0', '1.0.0', '1.0.1'];
  assert.deepEqual(sortVersions(list), ['1.0.0', '1.0.1']);
});

test('sortVersions returns a new array and leaves the input alone', () => {
  const input = ['1.10.0', 'x', '1.9.0', '1.9.0'];
  const copy = [...input];
  const out = sortVersions(input);
  assert.notEqual(out, input);
  assert.deepEqual(input, copy);
  const already = ['1.0.0', '1.1.0'];
  const out2 = sortVersions(already);
  assert.notEqual(out2, already);
  assert.deepEqual(out2, ['1.0.0', '1.1.0']);
});

test('sortVersions of an empty list is an empty list', () => {
  assert.deepEqual(sortVersions([]), []);
  assert.deepEqual(sortVersions(['nope']), []);
});

const npm = {
  versions: ['1.8.27', '1.8.28', '1.9.0'],
  time: {
    '1.8.27': '2020-05-01T00:00:00Z',
    '1.8.28': '2020-06-01T00:00:00Z',
    '1.9.0': '2020-07-01T00:00:00Z',
  },
};

test('versionAt returns the highest version published by the date', () => {
  assert.equal(versionAt(npm, '2020-06-11T00:00:00Z'), '1.8.28');
});

test('versionAt counts a version published exactly at the date', () => {
  assert.equal(versionAt(npm, '2020-06-01T00:00:00Z'), '1.8.28');
  assert.equal(versionAt(npm, '2020-05-01T00:00:00Z'), '1.8.27');
});

test('versionAt excludes a version published one millisecond later', () => {
  assert.equal(versionAt(npm, '2020-05-31T23:59:59.999Z'), '1.8.27');
});

test('versionAt returns null when nothing was published yet', () => {
  assert.equal(versionAt(npm, '2020-01-01'), null);
  assert.equal(versionAt(npm, '2020-04-30T23:59:59Z'), null);
  assert.equal(versionAt({ versions: [], time: {} }, '2030-01-01T00:00:00Z'), null);
});

test('versionAt returns the newest version for a date after everything', () => {
  assert.equal(versionAt(npm, '2030-01-01T00:00:00Z'), '1.9.0');
});

test('versionAt accepts epoch milliseconds', () => {
  assert.equal(versionAt(npm, Date.parse('2020-06-11T00:00:00Z')), '1.8.28');
  assert.equal(versionAt(npm, Date.parse('2020-06-01T00:00:00Z')), '1.8.28');
  assert.equal(versionAt(npm, Date.parse('2019-01-01T00:00:00Z')), null);
  assert.equal(versionAt(npm, 0), null);
});

test('versionAt ignores versions that have no publish time', () => {
  const partial = {
    versions: ['1.8.27', '1.8.28', '1.9.0'],
    time: { '1.8.27': '2020-05-01T00:00:00Z' },
  };
  assert.equal(versionAt(partial, '2030-01-01T00:00:00Z'), '1.8.27');
  assert.equal(versionAt({ versions: ['1.0.0'], time: {} }, '2030-01-01T00:00:00Z'), null);
});

test('versionAt picks the highest version, not the latest published, when a backport came later', () => {
  const backport = {
    versions: ['1.8.28', '1.9.0', '1.8.29'],
    time: {
      '1.8.28': '2020-06-01T00:00:00Z',
      '1.9.0': '2020-07-01T00:00:00Z',
      '1.8.29': '2020-08-01T00:00:00Z',
    },
  };
  assert.equal(versionAt(backport, '2020-09-01T00:00:00Z'), '1.9.0');
  assert.equal(versionAt(backport, '2020-07-15T00:00:00Z'), '1.9.0');
  assert.equal(versionAt(backport, '2020-06-15T00:00:00Z'), '1.8.28');
});

test('versionAt compares versions numerically when the list is unsorted', () => {
  const unsorted = {
    versions: ['1.8.10', '1.8.9', '1.8.2'],
    time: {
      '1.8.10': '2020-03-01T00:00:00Z',
      '1.8.9': '2020-02-01T00:00:00Z',
      '1.8.2': '2020-01-01T00:00:00Z',
    },
  };
  assert.equal(versionAt(unsorted, '2021-01-01T00:00:00Z'), '1.8.10');
  assert.equal(versionAt(unsorted, '2020-02-15T00:00:00Z'), '1.8.9');
});

test('versionAt does not modify its input', () => {
  const input = {
    versions: ['1.9.0', '1.8.27'],
    time: { '1.8.27': '2020-05-01T00:00:00Z', '1.9.0': '2020-07-01T00:00:00Z' },
  };
  const copy = structuredClone(input);
  versionAt(input, '2030-01-01T00:00:00Z');
  assert.deepEqual(input, copy);
});
