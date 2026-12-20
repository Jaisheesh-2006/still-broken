import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RETRY_CODES, RETRY_DELAYS_MS, renameWithRetry } from '../../src/tools/rename_retry.js';

const sum = (list) => list.reduce((a, b) => a + b, 0);
const codeError = (code) => Object.assign(new Error(`${code}: simulated`), { code });

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rename retry '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A wait that records its argument and resolves at once. */
const fakeWait = () => {
  const waits = [];
  return { waits, wait: async (ms) => { waits.push(ms); } };
};

/** A rename failing with `codes` in order (one per call), then calling the real rename. */
const failingThenReal = (codes) => {
  const calls = [];
  const fn = async (from, to) => {
    calls.push([from, to]);
    if (calls.length <= codes.length) throw codeError(codes[calls.length - 1]);
    await rename(from, to);
  };
  return { calls, fn };
};

test('constants: the retried codes and the delays', () => {
  assert.deepEqual([...RETRY_CODES], ['EPERM', 'EACCES', 'EBUSY']);
  assert.deepEqual([...RETRY_DELAYS_MS], [50, 100, 200, 400, 800, 1600]);
  assert.equal(sum(RETRY_DELAYS_MS), 3150);
  assert.ok(Object.isFrozen(RETRY_CODES));
  assert.ok(Object.isFrozen(RETRY_DELAYS_MS));
});

test('a first try that works is one try and no wait (real rename, default options)', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'a.json.1.tmp');
  const to = path.join(dir, 'a.json');
  await writeFile(from, 'new');
  await writeFile(to, 'old');
  assert.deepEqual(await renameWithRetry(from, to), { tries: 1 });
  assert.equal(await readFile(to, 'utf8'), 'new');
  await assert.rejects(access(from));
});

test('EPERM twice then success: the file is written, 3 tries, waits 50 then 100', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'chain.json.1.tmp');
  const to = path.join(dir, 'chain.json');
  await writeFile(from, 'payload');
  const { waits, wait } = fakeWait();
  const { calls, fn } = failingThenReal(['EPERM', 'EPERM']);
  const result = await renameWithRetry(from, to, { rename: fn, wait });
  assert.deepEqual(result, { tries: 3 });
  assert.deepEqual(waits, [50, 100]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], [from, to]);
  assert.equal(await readFile(to, 'utf8'), 'payload');
});

for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
  test(`${code} is retried`, async (t) => {
    const dir = await tempDir(t);
    const from = path.join(dir, 'x.tmp');
    const to = path.join(dir, 'x');
    await writeFile(from, code);
    const { waits, wait } = fakeWait();
    const { fn } = failingThenReal([code]);
    assert.deepEqual(await renameWithRetry(from, to, { rename: fn, wait }), { tries: 2 });
    assert.deepEqual(waits, [50]);
    assert.equal(await readFile(to, 'utf8'), code);
  });
}

test('a mix of retried codes keeps going', async () => {
  const { waits, wait } = fakeWait();
  let n = 0;
  const codes = ['EPERM', 'EBUSY', 'EACCES'];
  const rn = async () => { if (n < codes.length) throw codeError(codes[n++]); };
  assert.deepEqual(await renameWithRetry('a', 'b', { rename: rn, wait }), { tries: 4 });
  assert.deepEqual(waits, [50, 100, 200]);
});

test('a rename that always fails throws that error after 7 tries and waits summing 3150', async () => {
  const { waits, wait } = fakeWait();
  let tries = 0;
  const last = [];
  const rn = async () => { tries += 1; const e = codeError('EBUSY'); last.push(e); throw e; };
  await assert.rejects(renameWithRetry('a', 'b', { rename: rn, wait }), (error) => {
    assert.equal(error, last.at(-1), 'the last error, as it is');
    assert.equal(error.code, 'EBUSY');
    return true;
  });
  assert.equal(tries, 7);
  assert.equal(waits.length, 6);
  assert.deepEqual(waits, [50, 100, 200, 400, 800, 1600]);
  assert.equal(sum(waits), 3150);
});

test('ENOENT throws at once with no wait (real rename of a missing file)', async (t) => {
  const dir = await tempDir(t);
  const { waits, wait } = fakeWait();
  await assert.rejects(
    renameWithRetry(path.join(dir, 'missing.tmp'), path.join(dir, 'to'), { wait }),
    (error) => error.code === 'ENOENT',
  );
  assert.deepEqual(waits, []);
});

test('other codes (ENOENT, EXDEV) are thrown at once, after one try, with no wait', async () => {
  for (const code of ['ENOENT', 'EXDEV', 'EEXIST']) {
    const { waits, wait } = fakeWait();
    let tries = 0;
    const err = codeError(code);
    const rn = async () => { tries += 1; throw err; };
    await assert.rejects(renameWithRetry('a', 'b', { rename: rn, wait }), (error) => error === err, code);
    assert.equal(tries, 1, code);
    assert.deepEqual(waits, [], code);
  }
});

test('an error without a code is thrown at once', async () => {
  const { waits, wait } = fakeWait();
  let tries = 0;
  const err = new Error('boom');
  await assert.rejects(renameWithRetry('a', 'b', { rename: async () => { tries += 1; throw err; }, wait }), (e) => e === err);
  assert.equal(tries, 1);
  assert.deepEqual(waits, []);
});

test('delaysMs [] is a single try: a retriable error is thrown at once', async () => {
  const { waits, wait } = fakeWait();
  let tries = 0;
  const err = codeError('EPERM');
  await assert.rejects(
    renameWithRetry('a', 'b', { rename: async () => { tries += 1; throw err; }, wait, delaysMs: [] }),
    (e) => e === err,
  );
  assert.equal(tries, 1);
  assert.deepEqual(waits, []);
  assert.deepEqual(await renameWithRetry('a', 'b', { rename: async () => {}, wait, delaysMs: [] }), { tries: 1 });
});

test('custom delaysMs set the number of tries and the waits', async () => {
  const { waits, wait } = fakeWait();
  let tries = 0;
  const err = codeError('EACCES');
  await assert.rejects(
    renameWithRetry('a', 'b', { rename: async () => { tries += 1; throw err; }, wait, delaysMs: [0, 7] }),
    (e) => e === err,
  );
  assert.equal(tries, 3);
  assert.deepEqual(waits, [0, 7]);
});

test('an empty options object and an undefined option use the defaults', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'f.tmp');
  await writeFile(from, 'z');
  assert.deepEqual(await renameWithRetry(from, path.join(dir, 'f'), { rename: undefined, wait: undefined, delaysMs: undefined }), { tries: 1 });
  assert.equal(await readFile(path.join(dir, 'f'), 'utf8'), 'z');
});

test('bad input is a TypeError before any try', async () => {
  let tries = 0;
  const rn = async () => { tries += 1; };
  const wait = async () => {};
  const bad = [
    ['from empty', ['', 'b', { rename: rn, wait }]],
    ['from number', [5, 'b', { rename: rn, wait }]],
    ['from missing', [undefined, 'b', { rename: rn, wait }]],
    ['to empty', ['a', '', { rename: rn, wait }]],
    ['to null', ['a', null, { rename: rn, wait }]],
    ['rename not a function', ['a', 'b', { rename: 'x', wait }]],
    ['wait not a function', ['a', 'b', { rename: rn, wait: 5 }]],
    ['delaysMs not an array', ['a', 'b', { rename: rn, wait, delaysMs: 50 }]],
    ['delaysMs negative', ['a', 'b', { rename: rn, wait, delaysMs: [50, -1] }]],
    ['delaysMs NaN', ['a', 'b', { rename: rn, wait, delaysMs: [NaN] }]],
    ['delaysMs Infinity', ['a', 'b', { rename: rn, wait, delaysMs: [Infinity] }]],
    ['delaysMs string', ['a', 'b', { rename: rn, wait, delaysMs: ['50'] }]],
  ];
  for (const [name, args] of bad) {
    await assert.rejects(renameWithRetry(...args), TypeError, name);
  }
  assert.equal(tries, 0, 'no rename was tried');
});

test('default wait: a real timer is used between tries', async () => {
  let n = 0;
  const flaky = async () => {
    n += 1;
    if (n === 1) throw codeError('EPERM');
  };
  const result = await renameWithRetry('a', 'b', { rename: flaky, delaysMs: [1] });
  assert.deepEqual(result, { tries: 2 });
});

test('defaults: renames a real file with no options', async (t) => {
  const dir = await tempDir(t);
  const from = path.join(dir, 'from.txt');
  const to = path.join(dir, 'to.txt');
  await writeFile(from, 'hello');
  const result = await renameWithRetry(from, to);
  assert.equal(result.tries, 1);
  assert.equal(await readFile(to, 'utf8'), 'hello');
  await assert.rejects(access(from));
});
