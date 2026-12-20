import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VERDICTS, writeRecord, readRecord, updateRecord, listRecords } from '../../src/tools/ledger.js';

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
    costUsd: 0,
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
    costUsd: 0,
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
  assert.deepEqual(stored, { ...fullRecord, updatedAt: '1970-01-01T00:00:01.000Z' });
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
  assert.deepEqual(second, defaults(7, { title: 'second', updatedAt: '1970-01-01T00:00:02.000Z' }));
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
  assert.deepEqual(stored, defaults(929, { title: 'new', verdict: 'still_broken', updatedAt: '1970-01-01T00:00:01.000Z' }));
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
  assert.deepEqual(stored, { ...fullRecord, reason: 'changed my mind', updatedAt: '1970-01-01T00:00:05.000Z' });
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
  assert.deepEqual(stored, { ...fullRecord, updatedAt: '1970-01-01T00:00:09.000Z' });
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
  assert.deepEqual(stored, defaults(20, { title: 'a', verdict: 'could_not_reproduce', costUsd: 0.5, updatedAt: '1970-01-01T00:00:03.000Z' }));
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
