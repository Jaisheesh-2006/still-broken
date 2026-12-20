import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { SCORE_CLASSES, holdoutIssues, readKey, readKeyIssues, scoreNight, scoreVerdicts } from '../../src/report/score.js';

const ROOT = path.join(os.tmpdir(), 'still-broken-score-root');

const DEV = JSON.stringify([
  { issue: 1, verdict: 'still_broken', notes: 'x' },
  { issue: 2, verdict: 'already_fixed', fixed_in: '1.10.5' },
  { issue: 3, verdict: 'duplicate', duplicate_of: 1 },
  { issue: 4, verdict: 'could_not_reproduce' },
]);
const HOLDOUT = JSON.stringify([
  { issue: 100, verdict: 'already_fixed', fixed_in: '1.9.0' },
  { issue: 101, verdict: 'still_broken' },
]);

/** A readText fake that serves the fixtures and records every file asked for. */
const fakeRead = () => {
  const asked = [];
  const readText = async (file) => {
    asked.push(file);
    const base = path.basename(file);
    if (base === 'dev.json') return DEV;
    if (base === 'holdout.json') return HOLDOUT;
    throw new Error(`unexpected file ${file}`);
  };
  return { asked, readText };
};

// ---------- SCORE_CLASSES ----------

test('SCORE_CLASSES lists the four verdicts and none, frozen', () => {
  assert.deepEqual([...SCORE_CLASSES], ['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce', 'none']);
  assert.ok(Object.isFrozen(SCORE_CLASSES));
});

// ---------- readKeyIssues ----------

test('readKeyIssues returns issue numbers in order without duplicates', () => {
  assert.deepEqual(readKeyIssues('[{"issue":1272,"verdict":"already_fixed"},{"issue":933},{"issue":1272}]'), [1272, 933]);
});

test('readKeyIssues rejects non-arrays, bad JSON-shape and bad issue numbers', () => {
  assert.throws(() => readKeyIssues('{"issue":1}'), TypeError);
  assert.throws(() => readKeyIssues('[{"verdict":"x"}]'), TypeError);
  assert.throws(() => readKeyIssues('[{"issue":0}]'), TypeError);
  assert.throws(() => readKeyIssues('[{"issue":-3}]'), TypeError);
  assert.throws(() => readKeyIssues('[{"issue":1.5}]'), TypeError);
  assert.throws(() => readKeyIssues('[{"issue":"7"}]'), TypeError);
});

test('readKeyIssues does not leak verdicts', () => {
  const out = readKeyIssues('[{"issue":5,"verdict":"duplicate","duplicate_of":4}]');
  assert.deepEqual(out, [5]);
});

// ---------- readKey ----------

test('readKey keeps only issue, verdict, fixedIn and duplicateOf', () => {
  assert.deepEqual(readKey('[{"issue":929,"verdict":"still_broken","notes":"x"}]'), [
    { issue: 929, verdict: 'still_broken', fixedIn: null, duplicateOf: null },
  ]);
});

test('readKey maps fixed_in and duplicate_of', () => {
  assert.deepEqual(readKey(DEV), [
    { issue: 1, verdict: 'still_broken', fixedIn: null, duplicateOf: null },
    { issue: 2, verdict: 'already_fixed', fixedIn: '1.10.5', duplicateOf: null },
    { issue: 3, verdict: 'duplicate', fixedIn: null, duplicateOf: 1 },
    { issue: 4, verdict: 'could_not_reproduce', fixedIn: null, duplicateOf: null },
  ]);
});

test('readKey rejects malformed keys', () => {
  assert.throws(() => readKey('{"a":1}'), TypeError);
  assert.throws(() => readKey('[{"verdict":"still_broken"}]'), TypeError);
  assert.throws(() => readKey('[{"issue":0,"verdict":"still_broken"}]'), TypeError);
  assert.throws(() => readKey('[{"issue":1,"verdict":"maybe"}]'), TypeError);
  assert.throws(() => readKey('[{"issue":1,"verdict":"none"}]'), TypeError);
  assert.throws(() => readKey('[{"issue":1}]'), TypeError);
  assert.throws(
    () => readKey('[{"issue":1,"verdict":"still_broken"},{"issue":1,"verdict":"duplicate"}]'),
    TypeError,
  );
});

// ---------- scoreVerdicts ----------

const KEY = readKey(DEV);

test('scoreVerdicts scores the contract example', () => {
  const r = scoreVerdicts({
    records: [{ issue: 929, verdict: 'still_broken' }],
    key: [
      { issue: 929, verdict: 'still_broken', fixedIn: null, duplicateOf: null },
      { issue: 933, verdict: 'already_fixed', fixedIn: '1.10.5', duplicateOf: null },
    ],
  });
  assert.equal(r.scored, 2);
  assert.equal(r.correct, 1);
  assert.equal(r.accuracy, 0.5);
  assert.equal(r.unanswered, 1);
  assert.equal(r.confusion.still_broken.still_broken, 1);
  assert.equal(r.confusion.already_fixed.none, 1);
  assert.deepEqual(r.fixVersion, { checked: 0, matched: 0 });
  assert.deepEqual(r.issues, [
    { issue: 929, expected: 'still_broken', actual: 'still_broken', correct: true },
    { issue: 933, expected: 'already_fixed', actual: 'none', correct: false },
  ]);
});

test('scoreVerdicts confusion has every row and column, zeros included', () => {
  const r = scoreVerdicts({ records: [], key: KEY });
  const rows = ['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce'];
  assert.deepEqual(Object.keys(r.confusion).sort(), [...rows].sort());
  for (const row of rows) {
    assert.deepEqual(Object.keys(r.confusion[row]).sort(), [...SCORE_CLASSES].sort());
    for (const col of SCORE_CLASSES) {
      assert.equal(r.confusion[row][col], col === 'none' ? 1 : 0);
    }
  }
});

test('scoreVerdicts treats a null verdict like a missing record and counts wrong answers', () => {
  const r = scoreVerdicts({
    records: [
      { issue: 1, verdict: null },
      { issue: 2, verdict: 'still_broken' },
      { issue: 3, verdict: 'duplicate' },
      { issue: 99, verdict: 'duplicate' },
    ],
    key: KEY,
  });
  assert.equal(r.scored, 4);
  assert.equal(r.correct, 1);
  assert.equal(r.unanswered, 2);
  assert.equal(r.accuracy, 0.25);
  assert.equal(r.confusion.already_fixed.still_broken, 1);
  assert.equal(r.confusion.still_broken.none, 1);
  assert.deepEqual(
    r.issues.map((i) => i.issue),
    [1, 2, 3, 4],
  );
});

test('scoreVerdicts checks the fix version only for already_fixed answers on keys with fixedIn', () => {
  const key = [
    { issue: 1, verdict: 'already_fixed', fixedIn: '1.10.5', duplicateOf: null },
    { issue: 2, verdict: 'already_fixed', fixedIn: '1.9.0', duplicateOf: null },
    { issue: 3, verdict: 'already_fixed', fixedIn: '1.8.0', duplicateOf: null },
    { issue: 4, verdict: 'already_fixed', fixedIn: null, duplicateOf: null },
    { issue: 5, verdict: 'already_fixed', fixedIn: '1.7.0', duplicateOf: null },
  ];
  const r = scoreVerdicts({
    records: [
      { issue: 1, verdict: 'already_fixed', versions: { fix: '1.10.5' } },
      { issue: 2, verdict: 'already_fixed', versions: { fix: '1.9.1' } },
      { issue: 3, verdict: 'still_broken', versions: { fix: '1.8.0' } },
      { issue: 4, verdict: 'already_fixed', versions: { fix: '1.1.0' } },
      { issue: 5, verdict: 'already_fixed' },
    ],
    key,
  });
  assert.deepEqual(r.fixVersion, { checked: 3, matched: 1 });
});

test('scoreVerdicts rounds accuracy to 4 decimals and gives null for an empty key', () => {
  const key = [1, 2, 3].map((issue) => ({ issue, verdict: 'still_broken', fixedIn: null, duplicateOf: null }));
  const r = scoreVerdicts({ records: [{ issue: 1, verdict: 'still_broken' }], key });
  assert.equal(r.accuracy, 0.3333);
  const empty = scoreVerdicts({ records: [], key: [] });
  assert.equal(empty.scored, 0);
  assert.equal(empty.accuracy, null);
  assert.equal(empty.confusion.still_broken.none, 0);
});

test('scoreVerdicts rounds 2/3 up to 0.6667', () => {
  const key = [1, 2, 3].map((issue) => ({ issue, verdict: 'still_broken', fixedIn: null, duplicateOf: null }));
  const records = [1, 2].map((issue) => ({ issue, verdict: 'still_broken' }));
  assert.equal(scoreVerdicts({ records, key }).accuracy, 0.6667);
});

test('scoreVerdicts throws a TypeError for non-array input', () => {
  assert.throws(() => scoreVerdicts({ records: {}, key: [] }), TypeError);
  assert.throws(() => scoreVerdicts({ records: [], key: 'no' }), TypeError);
});

// ---------- scoreNight ----------

test('scoreNight without holdout reads only dev.json and returns holdout null', async () => {
  const { asked, readText } = fakeRead();
  const r = await scoreNight({ root: ROOT, records: [{ issue: 1, verdict: 'still_broken' }], readText });
  assert.equal(r.holdout, null);
  assert.equal(r.dev.scored, 4);
  assert.equal(r.dev.correct, 1);
  assert.ok(asked.length > 0);
  assert.ok(asked.every((f) => path.basename(f) !== 'holdout.json'));
  assert.ok(asked.some((f) => path.basename(f) === 'dev.json'));
});

test('scoreNight with holdout:false never reads holdout.json', async () => {
  const { asked, readText } = fakeRead();
  const r = await scoreNight({ root: ROOT, records: [], holdout: false, readText });
  assert.equal(r.holdout, null);
  assert.equal(asked.filter((f) => path.basename(f) === 'holdout.json').length, 0);
});

test('scoreNight with holdout:true scores both keys apart', async () => {
  const { asked, readText } = fakeRead();
  const records = [
    { issue: 1, verdict: 'still_broken' },
    { issue: 100, verdict: 'already_fixed', versions: { fix: '1.9.0' } },
  ];
  const r = await scoreNight({ root: ROOT, records, holdout: true, readText });
  assert.equal(r.dev.scored, 4);
  assert.equal(r.holdout.scored, 2);
  assert.equal(r.holdout.correct, 1);
  assert.equal(r.holdout.accuracy, 0.5);
  assert.deepEqual(r.holdout.fixVersion, { checked: 1, matched: 1 });
  assert.ok(asked.some((f) => path.basename(f) === 'holdout.json'));
  assert.equal(path.dirname(asked.find((f) => path.basename(f) === 'dev.json')), path.join(ROOT, 'eval'));
});

test('scoreNight with nightId scores only that night\'s records', async () => {
  const { readText } = fakeRead();
  const records = [
    { issue: 1, verdict: 'still_broken', nightId: 'night-a' },
    { issue: 2, verdict: 'already_fixed', nightId: 'night-b' },
    { issue: 3, verdict: 'duplicate' },
    { issue: 4, verdict: 'could_not_reproduce', nightId: 'night-a' },
  ];
  const r = await scoreNight({ root: ROOT, records, nightId: 'night-a', readText });
  assert.equal(r.dev.scored, 4);
  assert.equal(r.dev.correct, 2);
  assert.equal(r.dev.confusion.already_fixed.none, 1);
  assert.equal(r.dev.confusion.duplicate.none, 1);
});

test('scoreNight with nightId applies to the holdout too', async () => {
  const { readText } = fakeRead();
  const records = [
    { issue: 100, verdict: 'already_fixed', versions: { fix: '1.9.0' }, nightId: 'night-b' },
    { issue: 101, verdict: 'still_broken', nightId: 'night-a' },
  ];
  const r = await scoreNight({ root: ROOT, records, nightId: 'night-a', holdout: true, readText });
  assert.equal(r.holdout.scored, 2);
  assert.equal(r.holdout.correct, 1);
});

test('scoreNight with nightId null scores every record', async () => {
  const { readText } = fakeRead();
  const records = [
    { issue: 1, verdict: 'still_broken', nightId: 'night-a' },
    { issue: 2, verdict: 'already_fixed' },
  ];
  const r = await scoreNight({ root: ROOT, records, nightId: null, readText });
  assert.equal(r.dev.correct, 2);
});

test('scoreNight throws TypeError for a bad nightId', async () => {
  const { readText } = fakeRead();
  for (const nightId of ['', 5, {}]) {
    await assert.rejects(scoreNight({ root: ROOT, records: [], nightId, readText }), TypeError, String(nightId));
  }
});

test('scoreNight validates root and records', async () => {
  const { readText } = fakeRead();
  await assert.rejects(scoreNight({ root: 'relative/dir', records: [], readText }), TypeError);
  await assert.rejects(scoreNight({ root: ROOT, records: 'x', readText }), TypeError);
});

test('scoreNight rejects on a bad key and on an unreadable file', async () => {
  await assert.rejects(scoreNight({ root: ROOT, records: [], readText: async () => '{"nope":1}' }), TypeError);
  await assert.rejects(
    scoreNight({
      root: ROOT,
      records: [],
      readText: async () => {
        throw new Error('ENOENT');
      },
    }),
  );
});

// ---------- holdoutIssues ----------

test('holdoutIssues returns the issue numbers of holdout.json only', async () => {
  const { asked, readText } = fakeRead();
  assert.deepEqual(await holdoutIssues({ root: ROOT, readText }), [100, 101]);
  assert.deepEqual(asked.map((f) => path.basename(f)), ['holdout.json']);
});

test('holdoutIssues validates root, bad key and missing file', async () => {
  await assert.rejects(holdoutIssues({ root: 'rel', readText: async () => HOLDOUT }), TypeError);
  await assert.rejects(holdoutIssues({ root: ROOT, readText: async () => '[{"x":1}]' }), TypeError);
  await assert.rejects(
    holdoutIssues({
      root: ROOT,
      readText: async () => {
        throw new Error('ENOENT');
      },
    }),
  );
});
