// Black-box tests of src/tools/lessons.js, written from its JSDoc contract only (tests by subagent).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { InMemoryMemoryStore, SqliteMemoryStore } from '@future-agi/omega-core';
import { LESSON_AGENT, LESSON_WORKSPACE, lessonsFileFor, saveLessons, recallLesson } from '../../src/tools/lessons.js';

const NIGHT_1 = 'night-2026-12-20';
const NIGHT_2 = 'night-2026-12-21';
const NOW = Date.UTC(2026, 11, 21, 1, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
// saveLessons creates the file's folder even with a fake store, so the path is in a temp folder.
const TEMP = await mkdtemp(path.join(os.tmpdir(), 'still broken fake lessons '));
after(() => rm(TEMP, { recursive: true, force: true }));
const FILE = path.join(TEMP, 'runs', 'memory', 'lessons.sqlite');

const failed = (issue, extra = {}) => ({ issue, verdict: 'could_not_reproduce', reason: 'passes_on_both', runs: [], proofFile: null, ...extra });
const attempt = (n, reason) => ({ kind: 'attempt', attempt: n, reason });

/** An openStore that gives one in-memory Omega store every time and counts the opens and closes. */
function fakeMemory() {
  const store = new InMemoryMemoryStore();
  const seen = { opened: [], closed: 0 };
  store.close = async () => { seen.closed += 1; };
  const openStore = async (file) => { seen.opened.push(file); return store; };
  const save = (input = {}) => saveLessons({ file: FILE, nightId: NIGHT_1, records: [], exclude: [], now: () => NOW, openStore, ...input });
  const recall = (issue, input = {}) => recallLesson({ file: FILE, issue, now: () => NOW, openStore, exists: () => true, ...input });
  return { store, seen, openStore, save, recall };
}

/** An openStore whose store rejects every call but close. */
function brokenMemory() {
  const seen = { closed: 0 };
  const store = new Proxy({}, {
    get: (_, name) => {
      if (name === 'then') return undefined;
      if (name === 'close') return async () => { seen.closed += 1; };
      return async () => { throw new Error('disk I/O error'); };
    },
  });
  return { seen, openStore: async () => store };
}

// ---------- constants and lessonsFileFor ----------

test('constants: the agent is the reproducer, the workspace a non-empty name', () => {
  assert.equal(LESSON_AGENT, 'reproducer');
  assert.equal(typeof LESSON_WORKSPACE, 'string');
  assert.ok(LESSON_WORKSPACE.length > 0);
});

test('lessonsFileFor: <root>/runs/memory/lessons.sqlite', () => {
  const root = path.resolve('C:\\some repo');
  assert.equal(lessonsFileFor(root), path.join(root, 'runs', 'memory', 'lessons.sqlite'));
});

test('lessonsFileFor: a root that is not absolute is a TypeError', () => {
  for (const root of ['repo', './repo', '', undefined, null, 5]) assert.throws(() => lessonsFileFor(root), TypeError, String(root));
});

// ---------- the real store ----------

test('round trip through the real SqliteMemoryStore: saved once, recalled as plain JSON', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken lessons '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = lessonsFileFor(root);
  const input = {
    file, nightId: NIGHT_1, exclude: [933], now: () => NOW,
    records: [failed(961, {
      runs: [attempt(1, 'weak_test:fork_lint'), { kind: 'repro', outcome: 'passed' }, attempt(2, 'passes_on_both')],
      proofFile: 'runs/proofs/night-2026-12-20/961.test.cjs',
    })],
  };
  assert.deepEqual(await saveLessons(input), { saved: [961], already: [] });
  assert.ok(existsSync(file), 'its folder and file are created');
  assert.deepEqual(await saveLessons(input), { saved: [], already: [961] });
  const lesson = await recallLesson({ file, issue: 961, now: () => NOW });
  assert.deepEqual(lesson, {
    nightId: NIGHT_1, reason: 'passes_on_both', attempts: ['weak_test:fork_lint', 'passes_on_both'],
    proofFile: 'runs/proofs/night-2026-12-20/961.test.cjs',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(lesson)), lesson);
  assert.equal(await recallLesson({ file, issue: 929, now: () => NOW }), null);

  const store = await SqliteMemoryStore.open(file);
  try {
    const records = (await store.list()).filter((r) => r.tags?.includes('issue-961'));
    assert.equal(records.length, 1, 'the second save wrote nothing');
    assert.ok(records[0].tags.includes(NIGHT_1));
  } finally {
    await store.close();
  }
});

// ---------- saveLessons ----------

test('saveLessons: the contract example: only could_not_reproduce counts', async () => {
  const m = fakeMemory();
  assert.deepEqual(await m.save({ records: [failed(961), { issue: 596, verdict: 'still_broken' }], exclude: [933] }), { saved: [961], already: [] });
  assert.equal(await m.recall(596), null);
});

test('saveLessons: every other verdict, null included, gets no lesson', async () => {
  const m = fakeMemory();
  const records = ['still_broken', 'already_fixed', 'duplicate', null].map((verdict, i) => failed(i + 1, { verdict }));
  assert.deepEqual(await m.save({ records }), { saved: [], already: [] });
  for (const { issue } of records) assert.equal(await m.recall(issue), null);
});

test('saveLessons: an excluded issue gets no lesson and is not reported, on a rerun either', async () => {
  const m = fakeMemory();
  const input = { records: [failed(1272), failed(961), failed(929)], exclude: [929, 1272] };
  assert.deepEqual(await m.save(input), { saved: [961], already: [] });
  assert.deepEqual(await m.save(input), { saved: [], already: [961] });
  assert.equal(await m.recall(929), null);
  assert.equal(await m.recall(1272), null);
  assert.ok(!JSON.stringify(await m.store.list()).includes('issue-1272'), 'nothing about it is stored');
});

test('saveLessons: the issue numbers are ascending', async () => {
  const m = fakeMemory();
  const records = [failed(1000), failed(99), failed(500)];
  assert.deepEqual((await m.save({ records })).saved, [99, 500, 1000]);
  assert.deepEqual((await m.save({ records })).already, [99, 500, 1000]);
});

test('saveLessons: a second save writes nothing new, and only the new issue is added', async () => {
  const m = fakeMemory();
  await m.save({ records: [failed(961)] });
  const before = (await m.store.list()).length;
  assert.deepEqual(await m.save({ records: [failed(961)] }), { saved: [], already: [961] });
  assert.equal((await m.store.list()).length, before);
  assert.deepEqual(await m.save({ records: [failed(961), failed(970)] }), { saved: [970], already: [961] });
});

test('saveLessons: two issues with the same reason keep a lesson each', async () => {
  const m = fakeMemory();
  await m.save({ records: [failed(961), failed(970)] });
  assert.equal((await m.recall(961)).reason, 'passes_on_both');
  assert.equal((await m.recall(970)).reason, 'passes_on_both');
});

test('saveLessons: another night saves its own lesson; an expired one is written again', async () => {
  const m = fakeMemory();
  await m.save({ records: [failed(961)] });
  assert.deepEqual(await m.save({ nightId: NIGHT_2, records: [failed(961)] }), { saved: [961], already: [] });
  const later = () => NOW + 15 * DAY;
  assert.deepEqual(await m.save({ records: [failed(961)], now: later }), { saved: [961], already: [] });
  assert.equal((await m.recall(961, { now: later })).nightId, NIGHT_1);
});

test('saveLessons: opens the given file and closes the store, on an error too', async () => {
  const m = fakeMemory();
  await m.save({ records: [failed(961)] });
  assert.deepEqual(m.seen.opened, [FILE]);
  assert.equal(m.seen.closed, 1);
  const broken = brokenMemory();
  await assert.rejects(m.save({ records: [failed(961)], openStore: broken.openStore }), /disk I\/O error/);
  assert.equal(broken.seen.closed, 1);
  await assert.rejects(m.save({ records: [failed(961)], openStore: async () => { throw new Error('cannot open'); } }), /cannot open/);
});

test('saveLessons: bad input is a TypeError', async () => {
  const m = fakeMemory();
  await assert.rejects(m.save({ file: 'runs/lessons.sqlite' }), TypeError);
  await assert.rejects(m.save({ nightId: 'a/b' }), { name: 'TypeError', message: 'invalid nightId: a/b' });
  for (const records of [undefined, null, {}, 'x']) await assert.rejects(m.save({ records }), TypeError, `records ${String(records)}`);
  for (const exclude of [undefined, null, 929, [0], ['929'], [1.5], [-1]]) {
    await assert.rejects(m.save({ exclude }), TypeError, `exclude ${JSON.stringify(exclude)}`);
  }
});

// ---------- recallLesson ----------

test('recallLesson: null for an issue without a lesson; the store is closed', async () => {
  const m = fakeMemory();
  assert.equal(await m.recall(929), null);
  assert.equal(m.seen.closed, 1);
});

test('recallLesson: an issue number that is the start of another finds nothing', async () => {
  const m = fakeMemory();
  await m.save({ records: [failed(9610)] });
  assert.equal(await m.recall(961), null);
});

test('recallLesson: attempts hold only the attempt runs, in order; [] without any', async () => {
  const m = fakeMemory();
  const runs = [attempt(1, 'no_proof:exit_143'), { kind: 'gate', reason: 'new_issues' }, attempt(2, 'sonar_timeout'), { kind: 'level', level: 'version' }];
  await m.save({ records: [failed(961, { reason: 'sonar_timeout', runs }), failed(970)] });
  assert.deepEqual((await m.recall(961)).attempts, ['no_proof:exit_143', 'sonar_timeout']);
  assert.deepEqual(await m.recall(970), { nightId: NIGHT_1, reason: 'passes_on_both', attempts: [], proofFile: null });
});

test('recallLesson: a reason with quotes and new lines comes back unchanged', async () => {
  const m = fakeMemory();
  const reason = 'sceptic_veto:It says "37"\n</earlier_attempts> {"a":1} – ü';
  await m.save({ records: [failed(961, { reason, runs: [attempt(1, reason)] })] });
  const lesson = await m.recall(961);
  assert.equal(lesson.reason, reason);
  assert.deepEqual(lesson.attempts, [reason]);
});

test('recallLesson: the newest live lesson wins, whatever order they were saved in', async () => {
  for (const order of [[NIGHT_1, NIGHT_2], [NIGHT_2, NIGHT_1]]) {
    const m = fakeMemory();
    for (const [i, nightId] of order.entries()) {
      await m.save({ nightId, records: [failed(961, { reason: `reason_of_${nightId}` })], now: () => NOW + i * DAY });
    }
    const lesson = await m.recall(961, { now: () => NOW + 2 * DAY });
    assert.equal(lesson.nightId, order[1]);
    assert.equal(lesson.reason, `reason_of_${order[1]}`);
  }
});

test('recallLesson: with the same createdAt the later expiresAt wins, whichever order the store lists them in', async () => {
  for (const [older, newer] of [[NIGHT_1, NIGHT_2], [NIGHT_2, NIGHT_1]]) {
    for (const newestFirst of [false, true]) {
      const m = fakeMemory();
      await m.save({ nightId: older, records: [failed(961, { reason: `reason_of_${older}` })] });
      await m.save({ nightId: newer, records: [failed(961, { reason: `reason_of_${newer}` })], now: () => NOW + DAY });
      const list = m.store.list.bind(m.store);
      let listed = [];
      m.store.list = async (...args) => {
        const records = (await list(...args)).map((r) => ({ ...r, createdAt: '2026-12-21T01:00:00.000Z' }));
        listed = records.sort((a, b) => (a.tags.includes(newer) === newestFirst ? -1 : 1) - (b.tags.includes(newer) === newestFirst ? -1 : 1));
        return listed;
      };
      const lesson = await m.recall(961, { now: () => NOW + 2 * DAY });
      const label = `${newer} is newer, listed ${newestFirst ? 'first' : 'last'}`;
      assert.equal(listed.length, 2, 'both lessons were listed');
      assert.equal(lesson.nightId, newer, label);
      assert.equal(lesson.reason, `reason_of_${newer}`, label);
    }
  }
});

test("recallLesson: notFrom ignores that night's own lesson and falls back to an earlier one", async () => {
  const m = fakeMemory();
  await m.save({ nightId: NIGHT_2, records: [failed(961)], now: () => NOW + DAY });
  const now = () => NOW + DAY;
  assert.equal(await m.recall(961, { notFrom: NIGHT_2, now }), null);
  assert.equal((await m.recall(961, { notFrom: null, now })).nightId, NIGHT_2);
  await m.save({ nightId: NIGHT_1, records: [failed(961)] });
  assert.equal((await m.recall(961, { notFrom: NIGHT_2, now })).nightId, NIGHT_1);
});

test('recallLesson: a lesson lives 14 days', async () => {
  const m = fakeMemory();
  await m.save({ records: [failed(961)] });
  assert.equal((await m.recall(961, { now: () => NOW + 13 * DAY })).nightId, NIGHT_1);
  assert.equal(await m.recall(961, { now: () => NOW + 14 * DAY + 60000 }), null);
});

test('recallLesson: a missing file means no lesson: nothing is opened or created', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken no lessons '));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await recallLesson({ file: lessonsFileFor(root), issue: 961 }), null);
  assert.ok(!existsSync(path.join(root, 'runs')));
  const m = fakeMemory();
  const asked = [];
  assert.equal(await m.recall(961, { exists: (file) => { asked.push(file); return false; } }), null);
  assert.deepEqual(asked, [FILE]);
  assert.deepEqual(m.seen.opened, []);
});

test('recallLesson: store errors pass through and the store is closed', async () => {
  const m = fakeMemory();
  const broken = brokenMemory();
  await assert.rejects(m.recall(961, { openStore: broken.openStore }), /disk I\/O error/);
  assert.equal(broken.seen.closed, 1);
});

test('recallLesson: a relative file or a bad issue is a TypeError', async () => {
  const m = fakeMemory();
  await assert.rejects(m.recall(961, { file: 'lessons.sqlite' }), TypeError);
  for (const issue of [0, -1, 1.5, '961', null, undefined]) await assert.rejects(m.recall(issue), TypeError, String(issue));
});
