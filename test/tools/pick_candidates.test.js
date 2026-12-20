import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pickCandidates } from '../../src/tools/pick_candidates.js';

async function fixture(name) {
  const url = new URL(`../fixtures/pick_candidates/${name}`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

const NPM = {
  versions: ['1.8.27', '1.8.28', '1.9.0'],
  time: {
    '1.8.27': '2020-05-01T00:00:00Z',
    '1.8.28': '2020-06-01T00:00:00Z',
    '1.9.0': '2020-07-01T00:00:00Z',
  },
};

const CODE = '```js\ndayjs().format()\n```';

// A report that passes every rule: code, an expectation, and no version text (so the release at creation is used).
function issue(overrides = {}) {
  return {
    number: 1,
    title: 'format bug',
    body: `${CODE}\nexpected a value`,
    createdAt: '2020-06-15T00:00:00Z',
    labels: [],
    state: 'open',
    url: 'https://github.com/iamkun/dayjs/issues/1',
    ...overrides,
  };
}

function pick(overrides = {}, extra = {}) {
  return pickCandidates({ issues: [issue(overrides)], npm: NPM, ...extra });
}

function assertDropped(result, reason, number = 1) {
  assert.deepEqual(result, { candidates: [], dropped: [{ number, reason }] });
}

function assertKept(result, number = 1) {
  assert.equal(result.dropped.length, 0, `dropped: ${JSON.stringify(result.dropped)}`);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].number, number);
}

test('pickCandidates: the contract example is a candidate with the version from the issue text', () => {
  const result = pickCandidates({
    issues: [
      {
        number: 929,
        title: 'customParseFormat strict mode bug',
        createdAt: '2020-06-11T00:00:00Z',
        labels: [],
        state: 'open',
        url: 'u',
        body: 'dayjs 1.8.28\n```js\ndayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true)\n```\nexpected a valid date',
      },
    ],
    npm: {
      versions: ['1.8.27', '1.8.28'],
      time: { '1.8.27': '2020-05-01T00:00:00Z', '1.8.28': '2020-06-01T00:00:00Z' },
    },
  });
  assert.deepEqual(result, {
    candidates: [
      {
        number: 929,
        title: 'customParseFormat strict mode bug',
        reportedVersion: '1.8.28',
        versionSource: 'issue_text',
      },
    ],
    dropped: [],
  });
});

test('pickCandidates: a recorded set of issues is split into candidates and dropped, in input order', async () => {
  const issues = await fixture('issues.json');
  const timelines = await fixture('timelines.json');
  const npm = await fixture('npm.json');
  const expected = await fixture('expected.json');
  assert.deepEqual(pickCandidates({ issues, timelines, npm }), expected);
});

test('pickCandidates: no issues gives two empty lists', () => {
  assert.deepEqual(pickCandidates({ issues: [], npm: NPM }), { candidates: [], dropped: [] });
});

test('pickCandidates: a candidate has exactly number, title, reportedVersion and versionSource', () => {
  const [candidate] = pick({ number: 5, title: 'format bug' }).candidates;
  assert.deepEqual(Object.keys(candidate).sort(), ['number', 'reportedVersion', 'title', 'versionSource']);
});

test('pickCandidates: every issue lands in exactly one list and both lists keep the input order', () => {
  const issues = [
    issue({ number: 30 }),
    issue({ number: 10, labels: ['enhancement'] }),
    issue({ number: 20 }),
    issue({ number: 5, body: 'no code here, expected something' }),
    issue({ number: 25 }),
    issue({ number: 7, body: CODE }),
  ];
  const result = pickCandidates({ issues, npm: NPM });
  assert.deepEqual(
    result.candidates.map((c) => c.number),
    [30, 20, 25],
  );
  assert.deepEqual(result.dropped, [
    { number: 10, reason: 'feature_request' },
    { number: 5, reason: 'no_code_sample' },
    { number: 7, reason: 'no_expected_result' },
  ]);
  const seen = [...result.candidates, ...result.dropped].map((entry) => entry.number).sort((a, b) => a - b);
  assert.deepEqual(seen, [5, 7, 10, 20, 25, 30]);
});

test('pickCandidates: does not modify its input', () => {
  const input = {
    issues: [issue({ number: 1 }), issue({ number: 2, labels: ['feature'] })],
    timelines: { 1: [{ number: 9, state: 'open', merged: false, closesIssue: false }] },
    npm: structuredClone(NPM),
  };
  const copy = structuredClone(input);
  pickCandidates(input);
  assert.deepEqual(input, copy);
});

test('pickCandidates: is deterministic', () => {
  const input = { issues: [issue(), issue({ number: 2, labels: ['feature'] })], npm: NPM };
  assert.deepEqual(pickCandidates(input), pickCandidates(input));
});

// ---------- TypeError ----------

for (const [label, issues] of [
  ['undefined', undefined],
  ['an object', {}],
  ['a string', 'issues'],
  ['null', null],
]) {
  test(`pickCandidates: throws a TypeError when issues is ${label}`, () => {
    assert.throws(() => pickCandidates({ issues, npm: NPM }), TypeError);
  });
}

for (const [label, npm] of [
  ['missing', undefined],
  ['null', null],
  ['an empty object', {}],
  ['without a time object', { versions: ['1.8.28'] }],
  ['with time null', { versions: ['1.8.28'], time: null }],
  ['with time a string', { versions: ['1.8.28'], time: 'now' }],
  ['without a versions array', { time: {} }],
  ['with versions a string', { versions: '1.8.28', time: {} }],
  ['with versions an object', { versions: {}, time: {} }],
]) {
  test(`pickCandidates: throws a TypeError when npm is ${label}`, () => {
    assert.throws(() => pickCandidates({ issues: [issue()], npm }), TypeError);
  });
}

// ---------- rule 1: feature_request ----------

for (const label of [
  'feature',
  'Feature',
  'Feature Request',
  'type: feature',
  'new-feature',
  'enhancement',
  'Enhancement',
  'good enhancement idea',
  'ENHANCEMENT',
]) {
  test(`pickCandidates: the label ${JSON.stringify(label)} drops the issue as feature_request`, () => {
    assertDropped(pick({ labels: ['bug', label] }), 'feature_request');
  });
}

test('pickCandidates: ordinary labels do not drop an issue', () => {
  assertKept(pick({ labels: ['bug', 'plugin', 'help wanted', 'locale'] }));
});

for (const title of [
  'Feature request: add x',
  'Add x (feature request)',
  'FEATURE REQUEST',
  'this is a Feature Request for quarters',
  '[Feature] add x',
  '[feature] add x',
  '(Feature) add x',
  'Feature: add x',
  'Feature add x',
  'feature',
  'feat: add y',
  'Feat add y',
  '[feat] add y',
  '(feat) add y',
  '   feat: add y',
  '  [Feature] add x',
]) {
  test(`pickCandidates: the title ${JSON.stringify(title)} drops the issue as feature_request`, () => {
    assertDropped(pick({ title }), 'feature_request');
  });
}

for (const title of [
  'Features of format',
  'Featured plugin broken',
  'Feather format breaks',
  'format feature broken',
  'defeat the parser',
  'a [feat] not at the start',
]) {
  test(`pickCandidates: the title ${JSON.stringify(title)} is not treated as a feature request`, () => {
    assertKept(pick({ title }));
  });
}

// ---------- rule 2: no_code_sample ----------

for (const body of [
  '',
  'expected a different date',
  'dayjs 1.8.28 shows a wrong date, expected another',
  'I use dayjs to parse dates, expected x',
]) {
  test(`pickCandidates: the body ${JSON.stringify(body)} has no code sample`, () => {
    assertDropped(pick({ body }), 'no_code_sample');
  });
}

for (const [label, body] of [
  ['a fenced block with no dayjs call', '```\nfoo\n```\nexpected x'],
  ['a fenced block with a language', '```js\nconst a = 1\n```\nexpected x'],
  ['a dayjs( call without a fence', 'const d = dayjs(x)\nexpected y'],
  ['a dayjs( call inside a sentence', 'calling dayjs() gives a date, expected another'],
  ['a dayjs. call without a fence', 'dayjs.extend(utc)\nexpected y'],
  ['a dayjs.utc call without a fence', 'x = dayjs.utc()\nexpected y'],
]) {
  test(`pickCandidates: ${label} counts as a code sample`, () => {
    assertKept(pick({ body }));
  });
}

// ---------- rule 3: no_expected_result ----------

test('pickCandidates: code with no expectation words is dropped as no_expected_result', () => {
  assertDropped(pick({ body: CODE }), 'no_expected_result');
});

for (const phrase of [
  'I expect x',
  'Expected x',
  'EXPECTED x',
  'it should work',
  'Should be x',
  'instead of x',
  'Instead x',
  'the actual result',
  'Actually x',
  'the correct value',
  'an incorrect value',
  'a wrong value',
  'WRONG',
  'but got x',
  'but it got x',
  'but gets x',
  'but it gets x',
  'but return x',
  'but returns x',
  'but it returns x',
  'but give x',
  'but gives x',
  'but it gives x',
  'but show x',
  'but shows x',
  'but it shows x',
  'but output x',
  'but outputs x',
  'but it outputs x',
  'But Returns x',
  'BUT IT GIVES x',
]) {
  test(`pickCandidates: ${JSON.stringify(phrase)} in the body counts as an expected result`, () => {
    assertKept(pick({ body: `${CODE}\n${phrase}` }));
  });
}

for (const phrase of [
  'but it works',
  'but it prints x',
  'but then nothing',
  'it got x',
  'returns x',
  'It is a date',
  'but',
]) {
  test(`pickCandidates: ${JSON.stringify(phrase)} alone is not an expected result`, () => {
    assertDropped(pick({ body: `${CODE}\n${phrase}` }), 'no_expected_result');
  });
}

for (const title of ['Wrong output for format', 'format should not change', 'Expected a date, got NaN']) {
  test(`pickCandidates: an expectation word in the title (${JSON.stringify(title)}) is enough`, () => {
    assertKept(pick({ title, body: CODE }));
  });
}

test('pickCandidates: the expectation words are found anywhere in a multi-line body', () => {
  assertKept(pick({ body: `Steps:\n1. run\n${CODE}\n\nthanks\nthe output is incorrect` }));
});

// ---------- rule 3: a `//` result comment states the expected result ----------

const BODY_1272 = "dayjs(new Date(2020, 3, 1)).tz().daysInMonth() // returns 30\ndayjs(new Date(2020, 3, 1)).tz('America/New_York').daysInMonth() // returns 1";

function issue1272(body) {
  return { number: 1272, title: 'daysInMonth with tz', createdAt: '2020-12-01T00:00:00Z', labels: [], state: 'open', url: 'u', body };
}

test('pickCandidates: the contract example #1272 with only `// returns` comments is a candidate', () => {
  const result = pickCandidates({ issues: [issue1272(BODY_1272)], npm: NPM });
  assertKept(result, 1272);
  assert.deepEqual(result.candidates[0], { number: 1272, title: 'daysInMonth with tz', reportedVersion: '1.9.0', versionSource: 'release_at_creation' });
});

test('pickCandidates: #1272 with CRLF line endings is still a candidate', () => {
  assertKept(pickCandidates({ issues: [issue1272(BODY_1272.replace(/\n/g, '\r\n'))], npm: NPM }), 1272);
  assertKept(pickCandidates({ issues: [issue1272(`${BODY_1272.replace(/\n/g, '\r\n')}\r\n`)], npm: NPM }), 1272);
});

test('pickCandidates: #1272 without its result comments is dropped as no_expected_result', () => {
  const body = "dayjs(new Date(2020, 3, 1)).tz().daysInMonth()\ndayjs(new Date(2020, 3, 1)).tz('America/New_York').daysInMonth()";
  assertDropped(pickCandidates({ issues: [issue1272(body)], npm: NPM }), 'no_expected_result', 1272);
});

test('pickCandidates: the contract example: a feature-request-like comment with no expectation word is dropped', () => {
  assertDropped(pick({ title: 'week numbers', body: 'dayjs().week() // add support for ISO weeks' }), 'no_expected_result');
  assertDropped(pick({ title: 'week numbers', body: 'dayjs().week() // add support for ISO weeks\r\n' }), 'no_expected_result');
});

for (const comment of [
  '// returns 30',
  '// return 30',
  '// gives 30',
  '// outputs 30',
  '// prints 30',
  '// => 30',
  '// → 30',
  '//returns 30',
  '//=>30',
  '//→30',
  '//\treturns\t30',
  '//   returns   30',
  '// RETURNS 30',
  '// Prints "2020-01-01"',
  '// Gives NaN',
  '// Outputs Invalid Date',
  '// returns: 30',
  '// returns 1 (31 in UTC)',
]) {
  test(`pickCandidates: the result comment ${JSON.stringify(comment)} counts as an expected result`, () => {
    assertKept(pick({ body: `${CODE}\ndayjs().daysInMonth() ${comment}` }));
    assertKept(pick({ body: `\`\`\`js\ndayjs().daysInMonth() ${comment}\n\`\`\`` }), 1);
    assertKept(pick({ body: `${CODE}\r\n${comment}\r\n` }));
  });
}

for (const comment of [
  '// returns',
  '// returns   ',
  '// returns\t',
  '// =>',
  '// →',
  '// add support for weeks',
  '// returnsX',
  '// returnsX 30',
  '// it returns 30',
  '// this returns 30',
  '/* returns 30 */',
  '# returns 30',
  'returns 30',
]) {
  test(`pickCandidates: ${JSON.stringify(comment)} is not a result comment`, () => {
    assertDropped(pick({ body: `${CODE}\ndayjs().daysInMonth() ${comment}` }), 'no_expected_result');
    assertDropped(pick({ body: `${CODE}\r\ndayjs().daysInMonth() ${comment}\r\n` }), 'no_expected_result');
  });
}

test('pickCandidates: the value must be on the same line as the comment word', () => {
  assertDropped(pick({ body: `${CODE}\ndayjs().daysInMonth() // returns\n30` }), 'no_expected_result');
  assertDropped(pick({ body: `${CODE}\r\ndayjs().daysInMonth() // returns\r\n30` }), 'no_expected_result');
  assertDropped(pick({ body: `${CODE}\ndayjs().daysInMonth() // =>\n30` }), 'no_expected_result');
});

test('pickCandidates: a result comment does not override an earlier rule', () => {
  assertDropped(pick({ labels: ['enhancement'], body: `${CODE}\n// returns 30` }), 'feature_request');
  assertDropped(pick({ body: 'something // returns 30' }), 'no_code_sample');
});

// ---------- rule 4: linked_fix_pr ----------

const openClosing = { number: 50, state: 'open', merged: false, closesIssue: true };

test('pickCandidates: an open, unmerged closing pull request drops the issue as linked_fix_pr', () => {
  assertDropped(pick({}, { timelines: { 1: [openClosing] } }), 'linked_fix_pr');
});

test('pickCandidates: one qualifying pull request among several is enough', () => {
  const timelines = {
    1: [
      { number: 40, state: 'closed', merged: true, closesIssue: false },
      { number: 41, state: 'open', merged: false, closesIssue: false },
      openClosing,
    ],
  };
  assertDropped(pick({}, { timelines }), 'linked_fix_pr');
});

for (const [label, pr] of [
  ['a merged closing pull request', { number: 50, state: 'closed', merged: true, closesIssue: true }],
  ['an open pull request that does not close the issue', { number: 50, state: 'open', merged: false, closesIssue: false }],
  ['a closed, unmerged closing pull request', { number: 50, state: 'closed', merged: false, closesIssue: true }],
  ['a merged pull request that does not close the issue', { number: 50, state: 'closed', merged: true, closesIssue: false }],
]) {
  test(`pickCandidates: ${label} does not drop the issue`, () => {
    assertKept(pick({}, { timelines: { 1: [pr] } }));
  });
}

test('pickCandidates: a missing, empty or unrelated timeline entry means no linked pull requests', () => {
  assertKept(pick({}));
  assertKept(pick({}, { timelines: {} }));
  assertKept(pick({}, { timelines: { 1: [] } }));
  assertKept(pick({}, { timelines: { 2: [openClosing] } }));
});

test('pickCandidates: timelines are matched to issues by number', () => {
  const result = pickCandidates({
    issues: [issue({ number: 1 }), issue({ number: 2 }), issue({ number: 3 })],
    timelines: { 2: [openClosing] },
    npm: NPM,
  });
  assert.deepEqual(
    result.candidates.map((c) => c.number),
    [1, 3],
  );
  assert.deepEqual(result.dropped, [{ number: 2, reason: 'linked_fix_pr' }]);
});

// ---------- rule 5: the reported version ----------

function bodyWith(text) {
  return `${text}\n${CODE}\nexpected a value`;
}

function versionOf(overrides, extra, npm = NPM) {
  const result = pickCandidates({ issues: [issue(overrides)], npm, ...extra });
  assert.equal(result.dropped.length, 0, `dropped: ${JSON.stringify(result.dropped)}`);
  const [{ reportedVersion, versionSource }] = result.candidates;
  return { reportedVersion, versionSource };
}

for (const [label, text, expected] of [
  ['a bare version', 'dayjs 1.8.28 is affected', '1.8.28'],
  ['a v prefix', 'seen on v1.8.28', '1.8.28'],
  ['an npm style prefix', 'using dayjs@1.8.28', '1.8.28'],
  ['parentheses', 'version (1.8.28)', '1.8.28'],
  ['a trailing comma', 'version 1.8.28, node 20', '1.8.28'],
  ['a sentence-ending period', 'it broke in version 1.8.28.', '1.8.28'],
  ['the end of the text', 'version 1.8.27', '1.8.27'],
]) {
  test(`pickCandidates: finds a version written with ${label}`, () => {
    assert.deepEqual(versionOf({ body: bodyWith(text) }), {
      reportedVersion: expected,
      versionSource: 'issue_text',
    });
  });
}

for (const [label, text] of [
  ['a longer dotted run', 'dayjs 1.8.28.1 is affected'],
  ['a longer run on the left', 'dayjs 11.8.28 is affected'],
  ['a longer run on the right', 'dayjs 1.8.281 is affected'],
  ['digits before the first number', 'dayjs 21.8.28 is affected'],
  ['a version that is not published', 'dayjs 1.2.3 is affected'],
  ['no version at all', 'dayjs is affected'],
]) {
  test(`pickCandidates: ${label} is not a match and the release at creation is used`, () => {
    assert.deepEqual(versionOf({ body: bodyWith(text) }), {
      reportedVersion: '1.8.28',
      versionSource: 'release_at_creation',
    });
  });
}

test('pickCandidates: the first matching version in the text wins, not the highest or the first listed', () => {
  assert.equal(versionOf({ body: bodyWith('first 1.8.28 then 1.8.27') }).reportedVersion, '1.8.28');
  assert.equal(versionOf({ body: bodyWith('first 1.8.27 then 1.8.28') }).reportedVersion, '1.8.27');
});

test('pickCandidates: unpublished or malformed versions are skipped for the next real one', () => {
  assert.equal(versionOf({ body: bodyWith('1.2.3 and then 1.8.27') }).reportedVersion, '1.8.27');
  assert.equal(versionOf({ body: bodyWith('1.8.28.1 and then 1.8.27') }).reportedVersion, '1.8.27');
});

test('pickCandidates: the title is searched before the body', () => {
  const picked = versionOf({ title: 'broken on 1.8.27', body: bodyWith('also 1.8.28') });
  assert.deepEqual(picked, { reportedVersion: '1.8.27', versionSource: 'issue_text' });
});

test('pickCandidates: a version found only in the title counts as issue_text', () => {
  const picked = versionOf({ title: 'format breaks in v1.9.0' });
  assert.deepEqual(picked, { reportedVersion: '1.9.0', versionSource: 'issue_text' });
});

test('pickCandidates: a version in the text wins even if it was published after the issue was created', () => {
  const picked = versionOf({ body: bodyWith('dayjs 1.9.0'), createdAt: '2020-06-15T00:00:00Z' });
  assert.deepEqual(picked, { reportedVersion: '1.9.0', versionSource: 'issue_text' });
});

test('pickCandidates: the version in the text is only matched across the title and body, not other fields', () => {
  const picked = versionOf({ labels: ['1.8.27'], url: 'https://example.test/1.8.27' });
  assert.deepEqual(picked, { reportedVersion: '1.8.28', versionSource: 'release_at_creation' });
});

test('pickCandidates: a match is not allowed to span the title and the body', () => {
  const picked = versionOf({ title: 'broken in 1.8', body: bodyWith('27 is where it broke') });
  assert.equal(picked.versionSource, 'release_at_creation');
});

const BACKPORT_NPM = {
  versions: ['1.9.0', '1.10.0', '1.8.30', '1.2.0'],
  time: {
    '1.2.0': '2019-01-01T00:00:00Z',
    '1.9.0': '2020-05-01T00:00:00Z',
    '1.8.30': '2020-05-10T00:00:00Z',
    '1.10.0': '2020-08-01T00:00:00Z',
  },
};

test('pickCandidates: the release at creation is the highest version published before the issue, not the latest published', () => {
  const picked = versionOf({ createdAt: '2020-06-01T00:00:00Z' }, {}, BACKPORT_NPM);
  assert.deepEqual(picked, { reportedVersion: '1.9.0', versionSource: 'release_at_creation' });
});

test('pickCandidates: versions are compared numerically, so 1.10.0 is above 1.9.0', () => {
  const picked = versionOf({ createdAt: '2020-09-01T00:00:00Z' }, {}, BACKPORT_NPM);
  assert.deepEqual(picked, { reportedVersion: '1.10.0', versionSource: 'release_at_creation' });
});

test('pickCandidates: a version published at the exact creation time counts', () => {
  const exact = versionOf({ createdAt: '2020-08-01T00:00:00Z' }, {}, BACKPORT_NPM);
  assert.equal(exact.reportedVersion, '1.10.0');
  const withMillis = versionOf(
    { createdAt: '2020-06-01T00:00:00Z' },
    {},
    { versions: ['1.8.28'], time: { '1.8.28': '2020-06-01T00:00:00.000Z' } },
  );
  assert.equal(withMillis.reportedVersion, '1.8.28');
});

test('pickCandidates: a version published one second after creation does not count', () => {
  const picked = versionOf({ createdAt: '2020-07-31T23:59:59Z' }, {}, BACKPORT_NPM);
  assert.equal(picked.reportedVersion, '1.9.0');
});

test('pickCandidates: an issue created before any release is dropped as no_known_version', () => {
  assertDropped(pick({ createdAt: '2010-01-01T00:00:00Z' }), 'no_known_version');
});

test('pickCandidates: no published versions at all drops the issue as no_known_version', () => {
  const result = pickCandidates({ issues: [issue()], npm: { versions: [], time: {} } });
  assertDropped(result, 'no_known_version');
});

test('pickCandidates: a version in the text that is not published falls through to no_known_version when nothing else fits', () => {
  const result = pick({ body: bodyWith('dayjs 9.9.9'), createdAt: '2010-01-01T00:00:00Z' });
  assertDropped(result, 'no_known_version');
});

// ---------- the order of the rules ----------

test('pickCandidates: feature_request wins over every later reason', () => {
  const result = pick(
    { labels: ['feature'], body: 'nothing useful', createdAt: '2010-01-01T00:00:00Z' },
    { timelines: { 1: [openClosing] } },
  );
  assertDropped(result, 'feature_request');
});

test('pickCandidates: no_code_sample wins over the later reasons', () => {
  const result = pick(
    { body: 'nothing useful', createdAt: '2010-01-01T00:00:00Z' },
    { timelines: { 1: [openClosing] } },
  );
  assertDropped(result, 'no_code_sample');
});

test('pickCandidates: no_expected_result wins over linked_fix_pr and no_known_version', () => {
  const result = pick({ body: CODE, createdAt: '2010-01-01T00:00:00Z' }, { timelines: { 1: [openClosing] } });
  assertDropped(result, 'no_expected_result');
});

test('pickCandidates: linked_fix_pr wins over no_known_version', () => {
  const result = pick({ createdAt: '2010-01-01T00:00:00Z' }, { timelines: { 1: [openClosing] } });
  assertDropped(result, 'linked_fix_pr');
});

test('pickCandidates: a feature label wins over a title that would also be dropped', () => {
  assertDropped(pick({ title: 'feat: add y', labels: ['enhancement'], body: '' }), 'feature_request');
});

test('pickCandidates: a bug title that starts with Features is judged by the later rules', () => {
  assertDropped(pick({ title: 'Features of format', body: '' }), 'no_code_sample');
});
