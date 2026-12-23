import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  VERDICTS, MANUAL_LEDGER, nightLedgerDir, writeRecord, readRecord, updateRecord, listRecords, newestRecord, newestRecords,
  waitingFixPr, mistakenReportReason,
} from '../../src/tools/ledger.js';

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'still broken ledger-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function listOrEmpty(dir) {
  try {
    return await fs.readdir(dir);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

function defaults(issue, extra = {}) {
  return {
    issue,
    title: '',
    verdict: null,
    reason: '',
    proofFile: null,
    tz: null,
    versions: { reported: null, latest: null, fix: null },
    runs: [],
    commit: null,
    failingLine: null,
    duplicateOf: null,
    gate: null,
    nightId: null,
    sameFixAs: null,
    recheckOf: null,
    costUsd: 0,
    decidedAt: EPOCH_ISO,
    updatedAt: EPOCH_ISO,
    ...extra,
  };
}

const fullRecord = {
  issue: 929,
  title: 'format() wrong in Tokyo',
  verdict: 'already_fixed',
  reason: 'fixed by commit abc',
  proofFile: 'proofs/929.test.js',
  tz: 'Asia/Tokyo',
  versions: { reported: '1.8.0', latest: '1.11.0', fix: '1.10.5' },
  runs: [{ version: '1.8.0', outcome: 'failed_assertion', nested: { list: [1, 'two', null, true] } }, { version: '1.11.0', outcome: 'passed' }],
  commit: 'abcdef1234567890',
  failingLine: 'src/plugin/utc/index.js:42',
  duplicateOf: null,
  gate: { status: 'OK', conditions: [{ metric: 'coverage', value: 91.5 }] },
  nightId: 'night-2026-12-21',
  sameFixAs: 877,
  recheckOf: 'night-2026-12-20',
  costUsd: 1.25,
};

// ---------- VERDICTS ----------

test('VERDICTS lists the four final verdicts in order and is frozen', () => {
  assert.deepEqual([...VERDICTS], ['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce']);
  assert.ok(Array.isArray(VERDICTS));
  assert.ok(Object.isFrozen(VERDICTS));
});

// ---------- writeRecord ----------

test('writeRecord: example fills defaults and sets updatedAt from now', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({ dir, record: { issue: 929, verdict: 'still_broken' }, now: () => 0 });
  assert.deepEqual(stored, {
    issue: 929,
    title: '',
    verdict: 'still_broken',
    reason: '',
    proofFile: null,
    tz: null,
    versions: { reported: null, latest: null, fix: null },
    runs: [],
    commit: null,
    failingLine: null,
    duplicateOf: null,
    gate: null,
    nightId: null,
    sameFixAs: null,
    recheckOf: null,
    costUsd: 0,
    decidedAt: '1970-01-01T00:00:00.000Z',
    updatedAt: '1970-01-01T00:00:00.000Z',
  });
});

test('writeRecord: nightId defaults to null and keeps a valid night id', async (t) => {
  const dir = await makeTempDir(t);
  assert.equal((await writeRecord({ dir, record: { issue: 1 }, now: () => 0 })).nightId, null);
  const stored = await writeRecord({ dir, record: { issue: 2, nightId: 'night-2026-12-21' }, now: () => 0 });
  assert.equal(stored.nightId, 'night-2026-12-21');
  assert.equal((await readRecord({ dir, issue: 2 })).nightId, 'night-2026-12-21');
});

test('writeRecord: an invalid nightId is a TypeError', async (t) => {
  const dir = await makeTempDir(t);
  for (const nightId of ['', 'a/b', 5]) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, nightId }, now: () => 0 }), TypeError, `nightId=${String(nightId)}`);
  }
});

test('writeRecord: recheckOf defaults to null, keeps a night id, and an update keeps it', async (t) => {
  const dir = await makeTempDir(t);
  assert.equal((await writeRecord({ dir, record: { issue: 1 }, now: () => 0 })).recheckOf, null);
  await writeRecord({ dir, record: { issue: 2, recheckOf: 'night-2026-12-20' }, now: () => 0 });
  assert.equal((await readRecord({ dir, issue: 2 })).recheckOf, 'night-2026-12-20');
  assert.equal((await updateRecord({ dir, issue: 2, patch: { title: 'x' }, now: () => 0 })).recheckOf, 'night-2026-12-20');
});

test('writeRecord: a recheckOf that is not a night id is a TypeError and writes nothing', async (t) => {
  const dir = await makeTempDir(t);
  for (const recheckOf of ['', 'a/b', 5, {}]) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, recheckOf }, now: () => 0 }), TypeError, JSON.stringify(recheckOf));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: sameFixAs defaults to null, keeps an older issue, and leaves the verdict already_fixed', async (t) => {
  const dir = await makeTempDir(t);
  assert.equal((await writeRecord({ dir, record: { issue: 1 }, now: () => 0 })).sameFixAs, null);
  await writeRecord({ dir, record: { issue: 1300, verdict: 'already_fixed', commit: 'abc', sameFixAs: 1272 }, now: () => 0 });
  const kept = await updateRecord({ dir, issue: 1300, patch: { title: 'x' }, now: () => 0 });
  assert.equal(kept.sameFixAs, 1272);
  assert.equal(kept.verdict, 'already_fixed');
  assert.equal(kept.duplicateOf, null);
  assert.equal((await updateRecord({ dir, issue: 1300, patch: { sameFixAs: null }, now: () => 0 })).sameFixAs, null);
});

test('writeRecord: a sameFixAs that is not a positive integer is a TypeError and writes nothing', async (t) => {
  const dir = await makeTempDir(t);
  for (const sameFixAs of [0, -1, 1.5, '3', {}, true]) {
    await assert.rejects(writeRecord({ dir, record: { issue: 5, sameFixAs }, now: () => 0 }), TypeError, JSON.stringify(sameFixAs));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: a record with only an issue gets every default', async (t) => {
  const dir = await makeTempDir(t);
  assert.deepEqual(await writeRecord({ dir, record: { issue: 5 }, now: () => 0 }), defaults(5));
});

test('writeRecord: writes <issue>.json holding the stored record, and nothing else stays in dir', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({ dir, record: fullRecord, now: () => 1000 });
  assert.deepEqual(await fs.readdir(dir), ['929.json']);
  const onDisk = JSON.parse(await fs.readFile(path.join(dir, '929.json'), 'utf8'));
  assert.deepEqual(onDisk, stored);
});

test('writeRecord: keeps every supplied field and returns what readRecord returns', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({ dir, record: fullRecord, now: () => 1000 });
  assert.deepEqual(stored, { ...fullRecord, decidedAt: '1970-01-01T00:00:01.000Z', updatedAt: '1970-01-01T00:00:01.000Z' });
  assert.deepEqual(await readRecord({ dir, issue: 929 }), stored);
});

test('writeRecord: accepts every verdict and null', async (t) => {
  const dir = await makeTempDir(t);
  let issue = 1;
  for (const verdict of [...VERDICTS, null]) {
    const stored = await writeRecord({ dir, record: { issue, verdict }, now: () => 0 });
    assert.equal(stored.verdict, verdict);
    issue += 1;
  }
});

test('writeRecord: duplicateOf accepts a positive integer', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({ dir, record: { issue: 8, verdict: 'duplicate', duplicateOf: 3 }, now: () => 0 });
  assert.equal(stored.duplicateOf, 3);
});

test('writeRecord: missing versions sub-keys become null', async (t) => {
  const dir = await makeTempDir(t);
  const a = await writeRecord({ dir, record: { issue: 1, versions: { fix: '1.2.3' } }, now: () => 0 });
  assert.deepEqual(a.versions, { reported: null, latest: null, fix: '1.2.3' });
  const b = await writeRecord({ dir, record: { issue: 2, versions: {} }, now: () => 0 });
  assert.deepEqual(b.versions, { reported: null, latest: null, fix: null });
  const c = await writeRecord({ dir, record: { issue: 3, versions: { reported: '1.0.0', latest: '2.0.0' } }, now: () => 0 });
  assert.deepEqual(c.versions, { reported: '1.0.0', latest: '2.0.0', fix: null });
});

test('writeRecord: an updatedAt passed in is replaced by the ledger', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({
    dir,
    record: { issue: 4, updatedAt: '2000-01-01T00:00:00.000Z' },
    now: () => Date.UTC(2026, 11, 19, 10, 42, 7, 450),
  });
  assert.equal(stored.updatedAt, '2026-12-19T10:42:07.450Z');
  assert.equal((await readRecord({ dir, issue: 4 })).updatedAt, '2026-12-19T10:42:07.450Z');
});

test('writeRecord: now defaults to Date.now', async (t) => {
  const dir = await makeTempDir(t);
  const before = Date.now();
  const stored = await writeRecord({ dir, record: { issue: 4 } });
  const after = Date.now();
  const stamp = Date.parse(stored.updatedAt);
  assert.equal(new Date(stamp).toISOString(), stored.updatedAt);
  assert.ok(stamp >= before && stamp <= after);
});

test('writeRecord: creates dir recursively, including paths with spaces', async (t) => {
  const dir = path.join(await makeTempDir(t), 'deep folder', 'more spaces', 'ledger');
  await writeRecord({ dir, record: { issue: 12 }, now: () => 0 });
  assert.deepEqual(await fs.readdir(dir), ['12.json']);
});

test('writeRecord: writing the same issue twice leaves one record, the second', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 7, title: 'first', verdict: 'still_broken', reason: 'old' }, now: () => 1000 });
  const second = await writeRecord({ dir, record: { issue: 7, title: 'second' }, now: () => 2000 });
  assert.deepEqual(second, defaults(7, { title: 'second', decidedAt: '1970-01-01T00:00:02.000Z', updatedAt: '1970-01-01T00:00:02.000Z' }));
  assert.deepEqual(await readRecord({ dir, issue: 7 }), second);
  assert.deepEqual(await fs.readdir(dir), ['7.json']);
  assert.deepEqual(await listRecords({ dir }), [second]);
});

test('writeRecord: leaves no temp files behind after many writes', async (t) => {
  const dir = await makeTempDir(t);
  for (let i = 0; i < 5; i += 1) {
    await writeRecord({ dir, record: { issue: 3, title: `v${i}` }, now: () => i });
  }
  assert.deepEqual(await fs.readdir(dir), ['3.json']);
});

test('writeRecord: concurrent writes of different issues each leave exactly their own file', async (t) => {
  const dir = await makeTempDir(t);
  await Promise.all(Array.from({ length: 15 }, (_, i) => writeRecord({ dir, record: { issue: i + 1, title: `t${i + 1}` }, now: () => 0 })));
  const names = (await fs.readdir(dir)).sort();
  assert.deepEqual(names, Array.from({ length: 15 }, (_, i) => `${i + 1}.json`).sort());
  for (let i = 1; i <= 15; i += 1) {
    assert.equal((await readRecord({ dir, issue: i })).title, `t${i}`);
  }
});

test('writeRecord: does not change the record object it was given', async (t) => {
  const dir = await makeTempDir(t);
  const record = { issue: 6, versions: { fix: '1.0.0' }, updatedAt: 'x' };
  const copy = structuredClone(record);
  await writeRecord({ dir, record, now: () => 0 });
  assert.deepEqual(record, copy);
});

test('writeRecord: a plain JSON structure inside runs and gate survives unchanged', async (t) => {
  const dir = await makeTempDir(t);
  const runs = [{ a: null, b: [1, 2, { c: 'd' }], e: true, f: 1.5, g: 'text with "quotes" and\nnewline' }, {}];
  const gate = { status: 'OK', list: [], deep: { deeper: { deepest: [null] } } };
  const stored = await writeRecord({ dir, record: { issue: 2, runs, gate }, now: () => 0 });
  assert.deepEqual(stored.runs, runs);
  assert.deepEqual(stored.gate, gate);
  assert.deepEqual((await readRecord({ dir, issue: 2 })).runs, runs);
});

test('writeRecord: rejects a record that is not an object', async (t) => {
  const dir = await makeTempDir(t);
  for (const record of [null, undefined, 'text', 5, true, [], [{ issue: 1 }]]) {
    await assert.rejects(writeRecord({ dir, record, now: () => 0 }), TypeError, `record=${JSON.stringify(record)}`);
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: rejects an issue that is not a positive integer', async (t) => {
  const dir = await makeTempDir(t);
  for (const issue of [0, -1, 1.5, NaN, Infinity, '929', null, undefined, {}, true]) {
    await assert.rejects(writeRecord({ dir, record: { issue }, now: () => 0 }), TypeError, `issue=${String(issue)}`);
  }
  await assert.rejects(writeRecord({ dir, record: { title: 'no issue' }, now: () => 0 }), TypeError);
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: rejects a verdict outside VERDICTS and not null', async (t) => {
  const dir = await makeTempDir(t);
  for (const verdict of ['retry', 'fixed', '', 'STILL_BROKEN', 'still broken', 5, true, {}]) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, verdict }, now: () => 0 }), TypeError, `verdict=${String(verdict)}`);
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: rejects fields with the wrong type', async (t) => {
  const dir = await makeTempDir(t);
  const bad = [
    { title: 5 },
    { title: null },
    { reason: 5 },
    { proofFile: 5 },
    { proofFile: {} },
    { tz: 5 },
    { versions: 'x' },
    { versions: 5 },
    { versions: { reported: 1 } },
    { versions: { latest: 2 } },
    { versions: { fix: 3 } },
    { versions: { fix: {} } },
    { runs: {} },
    { runs: 'x' },
    { runs: null },
    { runs: [5] },
    { runs: ['text'] },
    { commit: 5 },
    { commit: {} },
    { duplicateOf: 0 },
    { duplicateOf: -2 },
    { duplicateOf: 1.5 },
    { duplicateOf: '3' },
    { gate: 'passed' },
    { gate: 5 },
    { costUsd: -1 },
    { costUsd: NaN },
    { costUsd: Infinity },
    { costUsd: '1' },
    { costUsd: null },
  ];
  for (const fields of bad) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, ...fields }, now: () => 0 }), TypeError, JSON.stringify(fields));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: keeps a valid failingLine', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({ dir, record: { issue: 933, failingLine: 'src/index.js:120' }, now: () => 0 });
  assert.deepEqual(stored, defaults(933, { failingLine: 'src/index.js:120', updatedAt: EPOCH_ISO }));
  assert.deepEqual(await readRecord({ dir, issue: 933 }), stored);
});

test('writeRecord: failingLine null or absent is stored as null', async (t) => {
  const dir = await makeTempDir(t);
  assert.equal((await writeRecord({ dir, record: { issue: 1, failingLine: null }, now: () => 0 })).failingLine, null);
  assert.equal((await writeRecord({ dir, record: { issue: 2 }, now: () => 0 })).failingLine, null);
  assert.equal((await readRecord({ dir, issue: 1 })).failingLine, null);
});

test('updateRecord: sets and resets failingLine', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 5, title: 'x' }, now: () => 0 });
  const set = await updateRecord({ dir, issue: 5, patch: { failingLine: 'src/plugin/utc/index.js:42' }, now: () => 0 });
  assert.equal(set.failingLine, 'src/plugin/utc/index.js:42');
  assert.equal(set.title, 'x');
  const reset = await updateRecord({ dir, issue: 5, patch: { failingLine: null }, now: () => 0 });
  assert.equal(reset.failingLine, null);
  await assert.rejects(updateRecord({ dir, issue: 5, patch: { failingLine: 'index.js' }, now: () => 0 }), TypeError);
  assert.equal((await readRecord({ dir, issue: 5 })).failingLine, null);
});

test('writeRecord: rejects an invalid failingLine and writes nothing', async (t) => {
  const dir = await makeTempDir(t);
  const bad = [5, {}, [], true, '', 'index.js', 'index.js:', 'index.js:0', 'index.js:-3', 'index.js:1.5', 'index.js:abc'];
  for (const failingLine of bad) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, failingLine }, now: () => 0 }), TypeError, JSON.stringify(failingLine));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: rejects an unknown top-level key or versions key', async (t) => {
  const dir = await makeTempDir(t);
  await assert.rejects(writeRecord({ dir, record: { issue: 1, verdcit: 'still_broken' }, now: () => 0 }), TypeError);
  await assert.rejects(writeRecord({ dir, record: { issue: 1, extra: true }, now: () => 0 }), TypeError);
  await assert.rejects(writeRecord({ dir, record: { issue: 1, versions: { fixed: '1.0.0' } }, now: () => 0 }), TypeError);
  await assert.rejects(writeRecord({ dir, record: { issue: 1, versions: { fix: '1.0.0', other: 'x' } }, now: () => 0 }), TypeError);
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: rejects a record that is not plain JSON inside runs or gate', async (t) => {
  const dir = await makeTempDir(t);
  const bad = [
    { runs: [{ when: new Date(0) }] },
    { runs: [{ fn() {} }] },
    { runs: [{ fn: () => 1 }] },
    { runs: [{ n: NaN }] },
    { runs: [{ n: Infinity }] },
    { runs: [{ u: undefined }] },
    { runs: [{ nested: { deep: [undefined] } }] },
    { runs: [{ nested: { deep: [new Date(0)] } }] },
    { gate: { when: new Date(0) } },
    { gate: { fn: () => 1 } },
    { gate: { n: NaN } },
    { gate: { u: undefined } },
    { gate: { list: [{ u: undefined }] } },
  ];
  for (const fields of bad) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, ...fields }, now: () => 0 }), TypeError, JSON.stringify(Object.keys(fields)));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('writeRecord: a rejected write leaves an earlier record for that issue unchanged', async (t) => {
  const dir = await makeTempDir(t);
  const good = await writeRecord({ dir, record: { issue: 9, title: 'keep me' }, now: () => 0 });
  await assert.rejects(writeRecord({ dir, record: { issue: 9, title: 'bad', verdict: 'retry' }, now: () => 5000 }), TypeError);
  assert.deepEqual(await readRecord({ dir, issue: 9 }), good);
  assert.deepEqual(await fs.readdir(dir), ['9.json']);
});

// ---------- decidedAt ----------

const iso = (ms) => new Date(ms).toISOString();

test('writeRecord: decidedAt is the one given, else the updatedAt passed in, else the new updatedAt', async (t) => {
  const dir = await makeTempDir(t);
  const given = await writeRecord({ dir, record: { issue: 1, decidedAt: iso(500), updatedAt: iso(700) }, now: () => 9000 });
  assert.deepEqual([given.decidedAt, given.updatedAt], [iso(500), iso(9000)]);
  const older = await writeRecord({ dir, record: { issue: 929, updatedAt: iso(0) }, now: () => 1000 });
  assert.deepEqual(older, defaults(929, { decidedAt: iso(0), updatedAt: iso(1000) }));
  const fresh = await writeRecord({ dir, record: { issue: 3 }, now: () => 2000 });
  assert.deepEqual([fresh.decidedAt, fresh.updatedAt], [iso(2000), iso(2000)]);
  const notIso = await writeRecord({ dir, record: { issue: 4, updatedAt: 'x' }, now: () => 3000 });
  assert.deepEqual([notIso.decidedAt, notIso.updatedAt], [iso(3000), iso(3000)]);
  assert.deepEqual(await readRecord({ dir, issue: 1 }), given);
});

test('writeRecord: an invalid decidedAt is a TypeError and writes nothing', async (t) => {
  const dir = await makeTempDir(t);
  for (const decidedAt of ['yesterday', '', 5, {}]) {
    await assert.rejects(writeRecord({ dir, record: { issue: 1, decidedAt }, now: () => 0 }), TypeError, JSON.stringify(decidedAt));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('updateRecord: decidedAt stays the existing record\'s, unless the patch sets it', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 1 }, now: () => 1000 });
  const kept = await updateRecord({ dir, issue: 1, patch: { title: 'x' }, now: () => 5000 });
  assert.deepEqual([kept.decidedAt, kept.updatedAt], [iso(1000), iso(5000)]);
  const set = await updateRecord({ dir, issue: 1, patch: { decidedAt: iso(3000) }, now: () => 6000 });
  assert.deepEqual([set.decidedAt, set.updatedAt], [iso(3000), iso(6000)]);
  await assert.rejects(updateRecord({ dir, issue: 1, patch: { decidedAt: 'yesterday' }, now: () => 7000 }), TypeError);
  assert.deepEqual(await readRecord({ dir, issue: 1 }), set);
});

test('updateRecord: a stored record without decidedAt keeps its updatedAt as decidedAt', async (t) => {
  const dir = await makeTempDir(t);
  await putRaw(dir, { issue: 1, title: 'old', updatedAt: iso(1000) });
  const stored = await updateRecord({ dir, issue: 1, patch: { title: 'new' }, now: () => 5000 });
  assert.deepEqual([stored.title, stored.decidedAt, stored.updatedAt], ['new', iso(1000), iso(5000)]);
});

// ---------- nightLedgerDir ----------

test('nightLedgerDir: <ledgerRoot>/<nightId>, manual included', () => {
  const root = path.join('some repo', 'runs', 'ledger');
  assert.equal(MANUAL_LEDGER, 'manual');
  assert.equal(nightLedgerDir(root, 'night-2026-12-21'), path.join(root, 'night-2026-12-21'));
  assert.equal(nightLedgerDir(root, MANUAL_LEDGER), path.join(root, 'manual'));
});

test('nightLedgerDir: a bad ledgerRoot or nightId is a TypeError', () => {
  for (const root of ['', null, undefined, 5]) assert.throws(() => nightLedgerDir(root, 'manual'), TypeError, String(root));
  for (const bad of ['', 'a/b', '..', '-x', 'night 1', 'x'.repeat(65)]) {
    assert.throws(() => nightLedgerDir('ledger', bad), { name: 'TypeError', message: `invalid nightId: ${bad}` }, bad);
  }
  for (const bad of [null, undefined, 5]) assert.throws(() => nightLedgerDir('ledger', bad), TypeError, String(bad));
});

// ---------- newestRecord, newestRecords ----------

/** Writes a record file exactly as given: records from before decidedAt can't be made with writeRecord. */
async function putRaw(dir, record) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${record.issue}.json`), JSON.stringify(record));
}

test('newestRecord: the latest decidedAt wins, whatever updatedAt or the folder name says', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  const newest = { issue: 7, title: 'newest', decidedAt: iso(3000), updatedAt: iso(3000) };
  await putRaw(path.join(ledgerRoot, 'a-night'), newest);
  await putRaw(path.join(ledgerRoot, 'z-night'), { issue: 7, title: 'patched later', decidedAt: iso(1000), updatedAt: iso(9000) });
  await putRaw(path.join(ledgerRoot, 'z-other'), { issue: 8, title: 'another issue', decidedAt: iso(8000), updatedAt: iso(8000) });
  assert.deepEqual(await newestRecord({ ledgerRoot, issue: 7 }), newest);
});

test('newestRecord: a record without decidedAt is ordered by updatedAt', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putRaw(path.join(ledgerRoot, 'n1'), { issue: 7, title: 'old layout', updatedAt: iso(5000) });
  await putRaw(path.join(ledgerRoot, 'n2'), { issue: 7, title: 'new layout', decidedAt: iso(4000), updatedAt: iso(9000) });
  assert.equal((await newestRecord({ ledgerRoot, issue: 7 })).title, 'old layout');
  await putRaw(path.join(ledgerRoot, 'n3'), { issue: 7, title: 'later', decidedAt: iso(6000), updatedAt: iso(6000) });
  assert.equal((await newestRecord({ ledgerRoot, issue: 7 })).title, 'later');
});

test('newestRecord: on equal times the later folder name wins, as plain strings', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  // Plain string order: 'Z' < 'manual' < 'n10' < 'n9'.
  for (const night of ['n9', 'Z', 'n10', 'manual']) await putRaw(path.join(ledgerRoot, night), { issue: 7, title: night, decidedAt: iso(1000), updatedAt: iso(1000) });
  assert.equal((await newestRecord({ ledgerRoot, issue: 7 })).title, 'n9');
  assert.deepEqual((await newestRecords({ ledgerRoot })).map((r) => r.title), ['n9']);
});

test('newestRecord: records made by hand count', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await writeRecord({ dir: nightLedgerDir(ledgerRoot, 'night-1'), record: { issue: 7, title: 'night' }, now: () => 1000 });
  const manual = await writeRecord({ dir: nightLedgerDir(ledgerRoot, MANUAL_LEDGER), record: { issue: 7, title: 'by hand' }, now: () => 2000 });
  assert.deepEqual(await newestRecord({ ledgerRoot, issue: 7 }), manual);
});

test('newestRecord: updating an old night\'s record does not make it the newest', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  const first = nightLedgerDir(ledgerRoot, 'night-1');
  await writeRecord({ dir: first, record: { issue: 7, title: 'first' }, now: () => 1000 });
  await writeRecord({ dir: nightLedgerDir(ledgerRoot, 'night-2'), record: { issue: 7, title: 'second' }, now: () => 2000 });
  await updateRecord({ dir: first, issue: 7, patch: { gate: { mode: 'sonar' } }, now: () => 9000 });
  assert.equal((await newestRecord({ ledgerRoot, issue: 7 })).title, 'second');
});

test('newestRecord and newestRecords: the verdict filter finds the newest record with that verdict', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  const put = (night, issue, verdict, ms) => putRaw(path.join(ledgerRoot, night), { issue, verdict, decidedAt: iso(ms), updatedAt: iso(ms) });
  await put('night-1', 2382, 'still_broken', 1000);
  await put('night-2', 2382, 'still_broken', 2000);
  await put('trial-3', 2382, 'could_not_reproduce', 3000);
  await put('night-1', 596, 'still_broken', 1000);
  await put('night-1', 1237, 'duplicate', 1000);
  assert.equal((await newestRecord({ ledgerRoot, issue: 2382 })).verdict, 'could_not_reproduce');
  assert.equal((await newestRecord({ ledgerRoot, issue: 2382, verdict: null })).verdict, 'could_not_reproduce');
  assert.equal((await newestRecord({ ledgerRoot, issue: 2382, verdict: 'still_broken' })).decidedAt, iso(2000));
  assert.equal(await newestRecord({ ledgerRoot, issue: 2382, verdict: 'already_fixed' }), null);
  assert.deepEqual((await newestRecords({ ledgerRoot })).map((r) => [r.issue, r.verdict]), [[596, 'still_broken'], [1237, 'duplicate'], [2382, 'could_not_reproduce']]);
  assert.deepEqual((await newestRecords({ ledgerRoot, verdict: 'still_broken' })).map((r) => [r.issue, r.decidedAt]), [[596, iso(1000)], [2382, iso(2000)]]);
  assert.deepEqual(await newestRecords({ ledgerRoot, verdict: 'already_fixed' }), []);
});

test('newestRecords: one record per issue over every night, sorted numerically', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await writeRecord({ dir: path.join(ledgerRoot, 'n1'), record: { issue: 100, title: 'old' }, now: () => 1000 });
  await writeRecord({ dir: path.join(ledgerRoot, 'n2'), record: { issue: 100, title: 'new' }, now: () => 2000 });
  await writeRecord({ dir: path.join(ledgerRoot, 'n2'), record: { issue: 99 }, now: () => 2000 });
  await writeRecord({ dir: path.join(ledgerRoot, 'manual'), record: { issue: 5 }, now: () => 0 });
  const records = await newestRecords({ ledgerRoot });
  assert.deepEqual(records.map((r) => r.issue), [5, 99, 100]);
  assert.equal(records[2].title, 'new');
});

test('newestRecord and newestRecords: files directly under the root, folders that are no night and stray files are ignored', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putRaw(ledgerRoot, { issue: 7, title: 'flat', decidedAt: iso(9000), updatedAt: iso(9000) });
  await fs.writeFile(path.join(ledgerRoot, '8.json'), 'not json');
  await fs.writeFile(path.join(ledgerRoot, 'notes'), 'a file named like a night');
  await putRaw(path.join(ledgerRoot, 'not a night'), { issue: 7, title: 'bad folder', decidedAt: iso(9000), updatedAt: iso(9000) });
  await putRaw(path.join(ledgerRoot, 'n1'), { issue: 7, title: 'night', decidedAt: iso(1000), updatedAt: iso(1000) });
  await fs.writeFile(path.join(ledgerRoot, 'n1', 'notes.txt'), 'not json');
  assert.equal((await newestRecord({ ledgerRoot, issue: 7 })).title, 'night');
  assert.equal(await newestRecord({ ledgerRoot, issue: 8 }), null);
  assert.deepEqual((await newestRecords({ ledgerRoot })).map((r) => r.title), ['night']);
});

test('newestRecord and newestRecords: a missing or empty root gives null and []', async (t) => {
  const empty = await makeTempDir(t);
  for (const ledgerRoot of [empty, path.join(empty, 'never created')]) {
    assert.equal(await newestRecord({ ledgerRoot, issue: 7 }), null);
    assert.deepEqual(await newestRecords({ ledgerRoot }), []);
  }
});

test('newestRecord and newestRecords: bad input is a TypeError', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  for (const bad of ['', null, undefined, 5]) {
    await assert.rejects(newestRecord({ ledgerRoot: bad, issue: 7 }), TypeError, String(bad));
    await assert.rejects(newestRecords({ ledgerRoot: bad }), TypeError, String(bad));
  }
  for (const issue of [0, -1, 1.5, '7', null, undefined]) await assert.rejects(newestRecord({ ledgerRoot, issue }), TypeError, String(issue));
  for (const verdict of ['fixed', '', 5]) {
    await assert.rejects(newestRecord({ ledgerRoot, issue: 7, verdict }), TypeError, String(verdict));
    await assert.rejects(newestRecords({ ledgerRoot, verdict }), TypeError, String(verdict));
  }
});

test('newestRecord and newestRecords: a record file that is not JSON rejects', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putRaw(path.join(ledgerRoot, 'n2'), { issue: 7, decidedAt: iso(1000), updatedAt: iso(1000) });
  await fs.mkdir(path.join(ledgerRoot, 'n1'));
  await fs.writeFile(path.join(ledgerRoot, 'n1', '7.json'), '{ broken');
  await assert.rejects(newestRecord({ ledgerRoot, issue: 7 }), Error);
  await assert.rejects(newestRecords({ ledgerRoot }), Error);
});

// ---------- waitingFixPr ----------

const prUrl = (number) => `https://github.com/fork/dayjs/pull/${number}`;
const fixGate = (number, over = {}) => ({
  mode: 'sonar', fix: { outcome: 'opened', reason: null, pr: { number, url: prUrl(number) }, attempts: 1, costUsd: 0.3, ...over },
});
const ASKING = 'night-2026-12-21';

/** Stores issue 596 with a fix result in one night's folder. */
const putFix = (ledgerRoot, night, gate, ms = 1000, extra = {}) => writeRecord({
  dir: nightLedgerDir(ledgerRoot, night), record: { issue: 596, verdict: 'still_broken', gate, ...extra }, now: () => ms,
});
const waiting = (ledgerRoot, exceptNight = ASKING) => waitingFixPr({ ledgerRoot, issue: 596, exceptNight });

test('waitingFixPr: the contract examples: another night\'s PR is found, the asking night\'s own is not', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, 'night-2026-12-20', fixGate(130));
  assert.deepEqual(await waiting(ledgerRoot), { nightId: 'night-2026-12-20', number: 130, url: prUrl(130), outcome: 'opened' });
  assert.equal(await waiting(ledgerRoot, 'night-2026-12-20'), null);
});

test('waitingFixPr: an updated PR counts', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, 'night-2026-12-20', fixGate(130, { outcome: 'updated' }));
  assert.deepEqual(await waiting(ledgerRoot), { nightId: 'night-2026-12-20', number: 130, url: prUrl(130), outcome: 'updated' });
});

test('waitingFixPr: any other outcome, or no usable PR number, gives null', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  const gates = [
    ...['gate_failed', 'no_fix', 'refused', 'merged', 'OPENED', '', null].map((outcome) => fixGate(130, { outcome })),
    ...[null, {}, { url: prUrl(130) }, ...[0, -1, 1.5, '130', null].map((number) => ({ number, url: prUrl(130) }))].map((pr) => fixGate(130, { pr })),
    { mode: 'sonar', fix: { outcome: 'opened' } }, { mode: 'sonar', fix: null }, { mode: 'sonar' }, {}, null,
    { mode: 'sonar', testPr: { number: 9, url: prUrl(9), outcome: 'opened' } },
  ];
  for (const gate of gates) {
    await putFix(ledgerRoot, 'night-2026-12-20', gate);
    assert.equal(await waiting(ledgerRoot), null, JSON.stringify(gate));
  }
});

test('waitingFixPr: a url that is not a string becomes null', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  for (const pr of [{ number: 130 }, { number: 130, url: null }, { number: 130, url: 5 }]) {
    await putFix(ledgerRoot, 'night-2026-12-20', fixGate(130, { pr }));
    assert.deepEqual(await waiting(ledgerRoot), { nightId: 'night-2026-12-20', number: 130, url: null, outcome: 'opened' }, JSON.stringify(pr));
  }
});

test('waitingFixPr: the record\'s verdict does not matter', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  for (const verdict of [...VERDICTS, null]) {
    await putFix(ledgerRoot, 'night-2026-12-20', fixGate(130), 1000, { verdict });
    assert.equal((await waiting(ledgerRoot))?.number, 130, String(verdict));
  }
});

test('waitingFixPr: another issue\'s PR is not this issue\'s', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, 'night-2026-12-20', fixGate(130), 1000, { issue: 59 });
  assert.equal(await waiting(ledgerRoot), null);
});

test('waitingFixPr: of several nights the latest decidedAt wins, whatever updatedAt or the folder name says', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, 'a-trial', fixGate(131), 3000);
  await putFix(ledgerRoot, 'z-night', fixGate(130), 9000, { decidedAt: iso(1000) });
  await putFix(ledgerRoot, ASKING, fixGate(140), 9500);
  assert.deepEqual(await waiting(ledgerRoot), { nightId: 'a-trial', number: 131, url: prUrl(131), outcome: 'opened' });
});

test('waitingFixPr: a newer record without a waiting PR does not hide an older one\'s', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, 'night-2026-12-18', fixGate(130), 1000);
  await putFix(ledgerRoot, 'night-2026-12-19', fixGate(131, { outcome: 'gate_failed' }), 2000);
  await putFix(ledgerRoot, 'night-2026-12-20', null, 3000, { verdict: 'could_not_reproduce' });
  assert.equal((await waiting(ledgerRoot))?.nightId, 'night-2026-12-18');
});

test('waitingFixPr: on equal times the later folder name wins, as plain strings', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  for (const [i, night] of ['n9', 'Z', 'n10', 'manual'].entries()) await putFix(ledgerRoot, night, fixGate(130 + i));
  assert.equal((await waiting(ledgerRoot))?.nightId, 'n9');
  assert.equal((await waiting(ledgerRoot, 'n9'))?.nightId, 'n10');
});

test('waitingFixPr: a record without decidedAt is ordered by updatedAt', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putRaw(path.join(ledgerRoot, 'n1'), { issue: 596, gate: fixGate(130), updatedAt: iso(5000) });
  await putRaw(path.join(ledgerRoot, 'n2'), { issue: 596, gate: fixGate(131), decidedAt: iso(4000), updatedAt: iso(9000) });
  assert.equal((await waiting(ledgerRoot))?.number, 130);
  await putRaw(path.join(ledgerRoot, 'n3'), { issue: 596, gate: fixGate(132), decidedAt: iso(6000), updatedAt: iso(6000) });
  assert.equal((await waiting(ledgerRoot))?.number, 132);
});

test('waitingFixPr: a record made by hand counts, and manual can ask too', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, MANUAL_LEDGER, fixGate(130));
  assert.equal((await waiting(ledgerRoot))?.nightId, 'manual');
  assert.equal(await waiting(ledgerRoot, MANUAL_LEDGER), null);
});

test('waitingFixPr: a missing or empty ledger root gives null, and nothing is created', async (t) => {
  const empty = await makeTempDir(t);
  assert.equal(await waiting(empty), null);
  assert.equal(await waiting(path.join(empty, 'never created')), null);
  assert.deepEqual(await fs.readdir(empty), []);
});

test('waitingFixPr: another night\'s broken record file rejects; the asking night\'s own is never read', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  await putFix(ledgerRoot, 'night-2026-12-19', fixGate(130));
  await fs.mkdir(path.join(ledgerRoot, ASKING));
  await fs.writeFile(path.join(ledgerRoot, ASKING, '596.json'), '{ broken');
  assert.equal((await waiting(ledgerRoot))?.number, 130);
  await assert.rejects(waiting(ledgerRoot, 'night-2026-12-19'), Error);
});

test('waitingFixPr: bad input is a TypeError', async (t) => {
  const ledgerRoot = await makeTempDir(t);
  const good = { ledgerRoot, issue: 596, exceptNight: ASKING };
  for (const bad of ['', null, undefined, 5]) await assert.rejects(waitingFixPr({ ...good, ledgerRoot: bad }), TypeError, String(bad));
  for (const issue of [0, -1, 1.5, '596', null, undefined]) await assert.rejects(waitingFixPr({ ...good, issue }), TypeError, String(issue));
  for (const exceptNight of ['', 'a/b', '..', 'night 1', 'x'.repeat(65)]) {
    await assert.rejects(waitingFixPr({ ...good, exceptNight }), { name: 'TypeError', message: `invalid nightId: ${exceptNight}` }, exceptNight);
  }
  for (const exceptNight of [null, undefined, 5]) await assert.rejects(waitingFixPr({ ...good, exceptNight }), TypeError, String(exceptNight));
});

// ---------- readRecord ----------

test('readRecord: returns the stored record', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await writeRecord({ dir, record: fullRecord, now: () => 42 });
  assert.deepEqual(await readRecord({ dir, issue: 929 }), stored);
});

test('readRecord: returns null when there is no record for that issue', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 1 }, now: () => 0 });
  assert.equal(await readRecord({ dir, issue: 2 }), null);
});

test('readRecord: returns null when dir does not exist', async (t) => {
  const dir = path.join(await makeTempDir(t), 'never created');
  assert.equal(await readRecord({ dir, issue: 1 }), null);
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('readRecord: rejects an issue that is not a positive integer with a TypeError', async (t) => {
  const dir = await makeTempDir(t);
  for (const issue of [0, -1, 1.5, NaN, Infinity, '1', null, undefined, {}]) {
    await assert.rejects(readRecord({ dir, issue }), TypeError, `issue=${String(issue)}`);
  }
});

test('readRecord: rejects with an Error when the file is not valid JSON', async (t) => {
  const dir = await makeTempDir(t);
  await fs.writeFile(path.join(dir, '5.json'), '{ this is not json');
  await assert.rejects(readRecord({ dir, issue: 5 }), (error) => error instanceof Error);
  await fs.writeFile(path.join(dir, '6.json'), '');
  await assert.rejects(readRecord({ dir, issue: 6 }), (error) => error instanceof Error);
});

// ---------- updateRecord ----------

test('updateRecord: creates a record from { issue } plus the patch when none exists', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await updateRecord({ dir, issue: 929, patch: { title: 'new', verdict: 'still_broken' }, now: () => 1000 });
  assert.deepEqual(stored, defaults(929, { title: 'new', verdict: 'still_broken', decidedAt: '1970-01-01T00:00:01.000Z', updatedAt: '1970-01-01T00:00:01.000Z' }));
  assert.deepEqual(await readRecord({ dir, issue: 929 }), stored);
  assert.deepEqual(await fs.readdir(dir), ['929.json']);
});

test('updateRecord: example patching versions.fix keeps reported and latest', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 929, versions: { reported: '1.8.0', latest: '1.11.0' } }, now: () => 0 });
  const stored = await updateRecord({ dir, issue: 929, patch: { versions: { fix: '1.10.5' } }, now: () => 1000 });
  assert.deepEqual(stored.versions, { reported: '1.8.0', latest: '1.11.0', fix: '1.10.5' });
  assert.equal(stored.updatedAt, '1970-01-01T00:00:01.000Z');
  assert.deepEqual(await readRecord({ dir, issue: 929 }), stored);
});

test('updateRecord: versions patch on a new record leaves the other versions null', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await updateRecord({ dir, issue: 3, patch: { versions: { latest: '2.0.0' } }, now: () => 0 });
  assert.deepEqual(stored.versions, { reported: null, latest: '2.0.0', fix: null });
});

test('updateRecord: a versions key set to null overwrites only that key', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 3, versions: { reported: '1.0.0', latest: '2.0.0', fix: '1.5.0' } }, now: () => 0 });
  const stored = await updateRecord({ dir, issue: 3, patch: { versions: { fix: null } }, now: () => 0 });
  assert.deepEqual(stored.versions, { reported: '1.0.0', latest: '2.0.0', fix: null });
});

test('updateRecord: fields not in the patch are kept', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: fullRecord, now: () => 0 });
  const stored = await updateRecord({ dir, issue: 929, patch: { reason: 'changed my mind' }, now: () => 5000 });
  assert.deepEqual(stored, { ...fullRecord, reason: 'changed my mind', decidedAt: EPOCH_ISO, updatedAt: '1970-01-01T00:00:05.000Z' });
});

test('updateRecord: the merge is shallow for runs and gate, which are replaced whole', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 4, runs: [{ a: 1 }, { b: 2 }], gate: { status: 'ERROR', extra: 1 } }, now: () => 0 });
  const stored = await updateRecord({ dir, issue: 4, patch: { runs: [{ c: 3 }], gate: { status: 'OK' } }, now: () => 0 });
  assert.deepEqual(stored.runs, [{ c: 3 }]);
  assert.deepEqual(stored.gate, { status: 'OK' });
});

test('updateRecord: a patch value of null resets a nullable field', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 4, verdict: 'duplicate', duplicateOf: 2, commit: 'abc', gate: { status: 'OK' } }, now: () => 0 });
  const stored = await updateRecord({ dir, issue: 4, patch: { verdict: null, duplicateOf: null, commit: null, gate: null }, now: () => 0 });
  assert.equal(stored.verdict, null);
  assert.equal(stored.duplicateOf, null);
  assert.equal(stored.commit, null);
  assert.equal(stored.gate, null);
});

test('updateRecord: an empty patch only refreshes updatedAt', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: fullRecord, now: () => 0 });
  const stored = await updateRecord({ dir, issue: 929, patch: {}, now: () => 9000 });
  assert.deepEqual(stored, { ...fullRecord, decidedAt: EPOCH_ISO, updatedAt: '1970-01-01T00:00:09.000Z' });
});

test('updateRecord: accepts a patch whose issue equals the issue', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await updateRecord({ dir, issue: 11, patch: { issue: 11, title: 'same' }, now: () => 0 });
  assert.equal(stored.issue, 11);
  assert.equal(stored.title, 'same');
});

test('updateRecord: a patch updatedAt is replaced by the ledger', async (t) => {
  const dir = await makeTempDir(t);
  const stored = await updateRecord({ dir, issue: 11, patch: { updatedAt: '2000-01-01T00:00:00.000Z' }, now: () => 3000 });
  assert.equal(stored.updatedAt, '1970-01-01T00:00:03.000Z');
});

test('updateRecord: now defaults to Date.now', async (t) => {
  const dir = await makeTempDir(t);
  const before = Date.now();
  const stored = await updateRecord({ dir, issue: 11, patch: { title: 'x' } });
  const after = Date.now();
  const stamp = Date.parse(stored.updatedAt);
  assert.ok(stamp >= before && stamp <= after);
});

test('updateRecord: repeated updates build on each other and leave one file', async (t) => {
  const dir = await makeTempDir(t);
  await updateRecord({ dir, issue: 20, patch: { title: 'a' }, now: () => 1000 });
  await updateRecord({ dir, issue: 20, patch: { verdict: 'could_not_reproduce' }, now: () => 2000 });
  const stored = await updateRecord({ dir, issue: 20, patch: { costUsd: 0.5 }, now: () => 3000 });
  assert.deepEqual(stored, defaults(20, { title: 'a', verdict: 'could_not_reproduce', costUsd: 0.5, decidedAt: '1970-01-01T00:00:01.000Z', updatedAt: '1970-01-01T00:00:03.000Z' }));
  assert.deepEqual(await fs.readdir(dir), ['20.json']);
});

test('updateRecord: does not change the patch it was given', async (t) => {
  const dir = await makeTempDir(t);
  const patch = { versions: { fix: '1.0.0' }, title: 't' };
  const copy = structuredClone(patch);
  await updateRecord({ dir, issue: 2, patch, now: () => 0 });
  assert.deepEqual(patch, copy);
});

test('updateRecord: rejects a patch whose issue differs from issue', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 11, title: 'keep' }, now: () => 0 });
  await assert.rejects(updateRecord({ dir, issue: 11, patch: { issue: 12 }, now: () => 5000 }), TypeError);
  assert.deepEqual(await fs.readdir(dir), ['11.json']);
  assert.equal((await readRecord({ dir, issue: 11 })).title, 'keep');
});

test('updateRecord: rejects an issue that is not a positive integer', async (t) => {
  const dir = await makeTempDir(t);
  for (const issue of [0, -1, 1.5, NaN, '3', null, undefined]) {
    await assert.rejects(updateRecord({ dir, issue, patch: {}, now: () => 0 }), TypeError, `issue=${String(issue)}`);
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('updateRecord: rejects a patch that is not an object', async (t) => {
  const dir = await makeTempDir(t);
  for (const patch of [null, undefined, 'x', 5, []]) {
    await assert.rejects(updateRecord({ dir, issue: 1, patch, now: () => 0 }), TypeError, `patch=${JSON.stringify(patch)}`);
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('updateRecord: rejects bad verdicts, wrong types, unknown keys and non-JSON values like writeRecord does', async (t) => {
  const dir = await makeTempDir(t);
  const bad = [
    { verdict: 'retry' },
    { verdict: 'fixed' },
    { title: 5 },
    { costUsd: -1 },
    { duplicateOf: 0 },
    { runs: {} },
    { versions: { reported: 1 } },
    { versions: { fixed: '1.0.0' } },
    { verdcit: 'still_broken' },
    { runs: [{ when: new Date(0) }] },
    { gate: { n: NaN } },
    { gate: { u: undefined } },
  ];
  for (const patch of bad) {
    await assert.rejects(updateRecord({ dir, issue: 1, patch, now: () => 0 }), TypeError, JSON.stringify(Object.keys(patch)));
  }
  assert.deepEqual(await listOrEmpty(dir), []);
});

test('updateRecord: a rejected patch leaves the existing record unchanged', async (t) => {
  const dir = await makeTempDir(t);
  const before = await writeRecord({ dir, record: fullRecord, now: () => 0 });
  await assert.rejects(updateRecord({ dir, issue: 929, patch: { verdict: 'fixed' }, now: () => 7000 }), TypeError);
  assert.deepEqual(await readRecord({ dir, issue: 929 }), before);
  assert.deepEqual(await fs.readdir(dir), ['929.json']);
});

// ---------- listRecords ----------

test('listRecords: returns [] when dir does not exist', async (t) => {
  const dir = path.join(await makeTempDir(t), 'never created');
  assert.deepEqual(await listRecords({ dir }), []);
});

test('listRecords: returns [] for an empty dir', async (t) => {
  const dir = await makeTempDir(t);
  assert.deepEqual(await listRecords({ dir }), []);
});

test('listRecords: returns every record sorted by issue number ascending, numerically', async (t) => {
  const dir = await makeTempDir(t);
  for (const issue of [100, 5, 1000, 99, 1, 20]) {
    await writeRecord({ dir, record: { issue, title: `t${issue}` }, now: () => 0 });
  }
  const records = await listRecords({ dir });
  assert.deepEqual(
    records.map((r) => r.issue),
    [1, 5, 20, 99, 100, 1000],
  );
  for (const record of records) {
    assert.equal(record.title, `t${record.issue}`);
    assert.deepEqual(record, await readRecord({ dir, issue: record.issue }));
  }
});

test('listRecords: ignores files whose name is not <digits>.json', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 2 }, now: () => 0 });
  await writeRecord({ dir, record: { issue: 10 }, now: () => 0 });
  // Garbage content proves these files are never parsed.
  for (const name of ['notes.txt', 'abc.json', '1a.json', 'a1.json', '3.json.tmp', '4.txt', 'README.md', '.json', '5.json.bak', '-6.json', '7.5.json', 'index']) {
    await fs.writeFile(path.join(dir, name), 'this is not json');
  }
  const records = await listRecords({ dir });
  assert.deepEqual(
    records.map((r) => r.issue),
    [2, 10],
  );
});

test('listRecords: after writing the same issue twice there is one entry, the second', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 7, title: 'first' }, now: () => 1000 });
  const second = await writeRecord({ dir, record: { issue: 7, title: 'second' }, now: () => 2000 });
  const records = await listRecords({ dir });
  assert.equal(records.length, 1);
  assert.deepEqual(records[0], second);
});

// ---------- mistakenReportReason ----------

const attemptRun = (attempt, sceptic = {}) => ({
  kind: 'attempt', attempt, proof: 'written', reason: 'fails_today', retry: false,
  sceptic: sceptic && { skipped: false, mistakenReport: false, veto: false, reason: 'Faithful.', ...sceptic },
});
const flagged = (over = {}) => ({ mistakenReport: true, reason: 'true is the correct result.', ...over });
const brokenRecord = (runs, over = {}) => ({ issue: 878, verdict: 'still_broken', runs, ...over });

test('mistakenReportReason: the contract examples: a flagged report, and a record from before the flag', () => {
  assert.equal(mistakenReportReason({
    issue: 878, verdict: 'still_broken',
    runs: [{ kind: 'attempt', attempt: 1, sceptic: { skipped: false, mistakenReport: true, veto: false, reason: 'true is the correct result.' } }],
  }), 'true is the correct result.');
  assert.equal(mistakenReportReason({
    issue: 596, verdict: 'still_broken', runs: [{ kind: 'attempt', attempt: 1, sceptic: { skipped: false, veto: false, reason: 'Faithful.' } }],
  }), null);
});

test('mistakenReportReason: only the last attempt decides, whatever runs follow it', () => {
  const repro = { kind: 'repro', attempt: 2, outcome: 'failed_assertion' };
  const gate = { kind: 'gate', attempt: 2, outcome: 'passed' };
  assert.equal(mistakenReportReason(brokenRecord([attemptRun(1, flagged()), repro, attemptRun(2), gate, repro])), null, 'only the first');
  assert.equal(
    mistakenReportReason(brokenRecord([attemptRun(1, { reason: 'First.' }), repro, attemptRun(2, flagged()), gate, repro])),
    'true is the correct result.', 'only the last',
  );
  assert.equal(mistakenReportReason(brokenRecord([attemptRun(1, flagged({ reason: 'First.' })), attemptRun(2, flagged({ reason: 'Last.' }))])), 'Last.');
  assert.equal(mistakenReportReason(brokenRecord([attemptRun(1, flagged()), attemptRun(2, null)])), null, 'the last has no Sceptic answer');
});

test('mistakenReportReason: null for every verdict but still_broken', () => {
  for (const verdict of [...VERDICTS.filter((v) => v !== 'still_broken'), null, undefined, 'fixed']) {
    assert.equal(mistakenReportReason(brokenRecord([attemptRun(1, flagged())], { verdict })), null, String(verdict));
  }
});

test('mistakenReportReason: only exactly true is a flag', () => {
  for (const mistakenReport of [false, null, undefined, 'true', 1, {}, [true]]) {
    assert.equal(mistakenReportReason(brokenRecord([attemptRun(1, flagged({ mistakenReport }))])), null, JSON.stringify(mistakenReport));
  }
});

test('mistakenReportReason: the reason is trimmed; a blank or non-string one is "no reason recorded"', () => {
  const reasonOf = (reason) => mistakenReportReason(brokenRecord([attemptRun(1, flagged({ reason }))]));
  assert.equal(reasonOf('  The issue misreads it.\n'), 'The issue misreads it.');
  for (const reason of ['', ' \n\t ', null, undefined, 5, {}]) assert.equal(reasonOf(reason), 'no reason recorded', JSON.stringify(reason));
});

test('mistakenReportReason: null for no record, no attempt and a malformed record', () => {
  for (const record of [
    null, undefined, {}, [], 'x', 5, { verdict: 'still_broken' }, brokenRecord(null), brokenRecord('x'), brokenRecord({}), brokenRecord([]),
    brokenRecord([null, 5, 'x']), brokenRecord([{ kind: 'repro', sceptic: flagged() }]), brokenRecord([{ kind: 'attempt', attempt: 1 }]),
    brokenRecord([{ kind: 'attempt', sceptic: null }]), brokenRecord([{ kind: 'attempt', sceptic: 'yes' }]),
  ]) {
    assert.equal(mistakenReportReason(record), null, JSON.stringify(record));
  }
});

test('mistakenReportReason: reads a stored record, and changes none', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: brokenRecord([attemptRun(1, flagged())]), now: () => 0 });
  const stored = await readRecord({ dir, issue: 878 });
  const copy = structuredClone(stored);
  assert.equal(mistakenReportReason(stored), 'true is the correct result.');
  assert.deepEqual(stored, copy);
});

test('listRecords: reflects updates made with updateRecord', async (t) => {
  const dir = await makeTempDir(t);
  await writeRecord({ dir, record: { issue: 1 }, now: () => 0 });
  await updateRecord({ dir, issue: 2, patch: { verdict: 'duplicate', duplicateOf: 1 }, now: () => 0 });
  const records = await listRecords({ dir });
  assert.deepEqual(
    records.map((r) => [r.issue, r.verdict, r.duplicateOf]),
    [
      [1, null, null],
      [2, 'duplicate', 1],
    ],
  );
});
