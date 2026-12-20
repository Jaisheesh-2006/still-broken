import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile, access, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileOmegaAuditLogStore, auditChainAnchorPath } from '@future-agi/omega-core';
import { AUDIT_FILE, MIN_KEY_BYTES, auditChainPaths, auditKey, openAuditChain, takeLock } from '../../src/tools/audit_chain.js';

const KEY = 'test-audit-key-0123456789abcdef';
const OTHER_KEY = 'another-key-fedcba9876543210';
const T0 = Date.UTC(2026, 11, 19, 1, 0, 0);

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function tempRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken audit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** A clock that advances one second per call, starting at T0. */
function ticking(start = T0) {
  let ms = start - 1000;
  return () => {
    ms += 1000;
    return ms;
  };
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function readLedger(dir) {
  return JSON.parse(await readFile(path.join(dir, AUDIT_FILE), 'utf8'));
}

async function writeLedger(dir, ledger) {
  await writeFile(path.join(dir, AUDIT_FILE), `${JSON.stringify(ledger, null, 2)}\n`);
}

function verify(dir, key = KEY) {
  return new FileOmegaAuditLogStore(path.join(dir, AUDIT_FILE), Buffer.from(key, 'utf8')).verifyChain();
}

function line(i, issue = 929, step = 'run_repro') {
  return `2026-12-19T01:00:0${i}Z  #${issue ?? '-'}  ${step}  passed  $0.0000`;
}

/** Opens a chain in a fresh dir, appends `count` lines, closes it. */
async function makeChain(t, count = 3, extra = {}) {
  const root = await tempRoot(t);
  const dir = path.join(root, 'runs', 'audit', 'night-2026-12-19');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking(), ...extra });
  const results = [];
  for (let i = 0; i < count; i += 1) results.push(await chain.append({ line: line(i), issue: 929, step: 'run_repro' }));
  await chain.close();
  return { root, dir, results };
}

// ---------------------------------------------------------------------------
// constants, auditChainPaths, auditKey
// ---------------------------------------------------------------------------

test('constants', () => {
  assert.equal(AUDIT_FILE, 'audit.json');
  assert.equal(MIN_KEY_BYTES, 16);
});

test('auditChainPaths names the files exactly as Omega does', () => {
  const dir = path.join('runs', 'audit', 'night-2026-12-19');
  const paths = auditChainPaths(dir);
  const file = path.join(dir, 'audit.json');
  assert.deepEqual(paths, { file, anchor: `${file}.anchor`, lock: `${file}.lock` });
  assert.equal(paths.anchor, auditChainAnchorPath(file));
});

test('auditChainPaths works with spaces in the path', () => {
  const dir = path.join(os.tmpdir(), 'a dir with spaces');
  assert.equal(auditChainPaths(dir).file, path.join(dir, 'audit.json'));
});

for (const bad of ['', null, undefined, 5, {}, ['runs']]) {
  test(`auditChainPaths throws TypeError for ${JSON.stringify(bad)}`, () => {
    assert.throws(() => auditChainPaths(bad), TypeError);
  });
}

test('auditKey turns a string into its UTF-8 bytes', () => {
  const key = auditKey('0123456789abcdef');
  assert.ok(Buffer.isBuffer(key));
  assert.equal(key.length, 16);
  assert.ok(key.equals(Buffer.from('0123456789abcdef', 'utf8')));
});

test('auditKey counts UTF-8 bytes, not characters', () => {
  const eightTwoByteChars = 'é'.repeat(8);
  assert.equal(auditKey(eightTwoByteChars).length, 16);
  assert.throws(() => auditKey('é'.repeat(7)), TypeError);
});

test('auditKey accepts a Buffer of at least 16 bytes', () => {
  const buffer = Buffer.alloc(32, 7);
  const key = auditKey(buffer);
  assert.ok(Buffer.isBuffer(key));
  assert.ok(key.equals(buffer));
});

for (const [name, bad] of [
  ['a 15-character string', '0123456789abcde'],
  ['an empty string', ''],
  ['a 15-byte Buffer', Buffer.alloc(15, 1)],
  ['undefined', undefined],
  ['null', null],
  ['a number', 1234567890123456],
  ['an object', { key: '0123456789abcdef' }],
]) {
  test(`auditKey throws TypeError for ${name}`, () => {
    assert.throws(() => auditKey(bad), TypeError);
  });
}

// ---------------------------------------------------------------------------
// openAuditChain: a valid chain
// ---------------------------------------------------------------------------

test('a fresh chain: dir is created, appends are indexed, and Omega verifies the chain', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'runs', 'audit', 'night-2026-12-19');
  const chain = await openAuditChain({ dir, key: KEY, now: () => 0 });
  assert.equal(chain.file, path.join(dir, 'audit.json'));
  assert.equal(chain.length, 0);

  const text = '1970-01-01T00:00:00Z  #929  run_repro  passed  $0.0000';
  const first = await chain.append({ line: text, issue: 929, step: 'run_repro' });
  const fingerprint = sha256(text);
  assert.deepEqual(first, {
    index: 0,
    entryId: `audit-000000000000-${fingerprint.slice(0, 12)}`,
    hash: first.hash,
    fingerprint,
    recordedAt: '1970-01-01T00:00:00.000Z',
    anchored: true,
  });
  assert.match(first.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(first)), first);

  const second = await chain.append({ line: 'second line', issue: null, step: 'night_start' });
  assert.equal(second.index, 1);
  assert.equal(second.entryId, `audit-000000000001-${sha256('second line').slice(0, 12)}`);
  assert.equal(second.anchored, true);
  await chain.close();

  assert.deepEqual(await verify(dir), { ok: true, length: 2 });
});

test('the ledger file has the Omega layout and the authorizations the contract lists', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const now = ticking();
  const chain = await openAuditChain({ dir, key: KEY, now, principalId: 'tester' });
  const a = await chain.append({ line: 'line A', issue: 929, step: 'run_repro' });
  const b = await chain.append({ line: 'line B', issue: null, step: 'night_end' });
  await chain.close();

  const text = await readFile(path.join(dir, AUDIT_FILE), 'utf8');
  const ledger = JSON.parse(text);
  assert.equal(text, `${JSON.stringify(ledger, null, 2)}\n`);
  assert.equal(ledger.version, 1);
  assert.equal(ledger.entries.length, 2);

  const [e0, e1] = ledger.entries;
  assert.equal(e0.entryId, a.entryId);
  assert.equal(e0.hash, a.hash);
  assert.equal(e0.recordedAt, a.recordedAt);
  assert.equal(e0.alg, 'hmac-sha256');
  assert.equal(e0.anchored, true);
  assert.deepEqual(e0.authorization, {
    protocol: 'omega-operation-authorization/v0',
    authorizationId: 'log-line-0',
    fingerprint: sha256('line A'),
    at: a.recordedAt,
    principalId: 'tester',
    action: 'run_repro',
    resource: 'issue',
    resourceId: '929',
    decision: 'allow',
    reasons: ['runs log line'],
  });

  assert.equal(e1.entryId, b.entryId);
  assert.equal(e1.previousHash, e0.hash);
  assert.equal(e1.alg, 'hmac-sha256');
  assert.equal(e1.anchored, true);
  assert.deepEqual(e1.authorization, {
    protocol: 'omega-operation-authorization/v0',
    authorizationId: 'log-line-1',
    fingerprint: sha256('line B'),
    at: b.recordedAt,
    principalId: 'tester',
    action: 'night_end',
    resource: 'night',
    decision: 'allow',
    reasons: ['runs log line'],
  });
  assert.ok(!Object.hasOwn(e1.authorization, 'resourceId'));

  // recordedAt comes from the injected clock
  for (const entry of ledger.entries) {
    assert.match(entry.recordedAt, /^2026-12-19T01:00:\d\d\.000Z$/);
  }
  assert.ok(await exists(path.join(dir, 'audit.json.anchor')));
});

test('the default principalId is still-broken-night', async (t) => {
  const { dir } = await makeChain(t, 1);
  const ledger = await readLedger(dir);
  assert.equal(ledger.entries[0].authorization.principalId, 'still-broken-night');
});

test('the fingerprint is of the line exactly as given (no newline added, UTF-8)', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  const text = '  été  #1  step  ünïcode \t';
  const result = await chain.append({ line: text, issue: 1, step: 'step' });
  await chain.close();
  assert.equal(result.fingerprint, sha256(text));
  assert.notEqual(result.fingerprint, sha256(`${text}\n`));
});

test('a Buffer key works and Omega verifies with the same bytes', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: Buffer.from(KEY, 'utf8'), now: ticking() });
  await chain.append({ line: 'x', issue: 1, step: 's' });
  await chain.close();
  assert.deepEqual(await verify(dir), { ok: true, length: 1 });
});

test('concurrent appends are serialised in call order', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  const results = await Promise.all(
    [0, 1, 2, 3, 4].map((i) => chain.append({ line: `concurrent ${i}`, issue: i + 1, step: 'step' })),
  );
  await chain.close();
  assert.deepEqual(results.map((r) => r.index), [0, 1, 2, 3, 4]);
  assert.deepEqual(results.map((r) => r.fingerprint), [0, 1, 2, 3, 4].map((i) => sha256(`concurrent ${i}`)));
  assert.deepEqual(await verify(dir), { ok: true, length: 5 });
});

// ---------------------------------------------------------------------------
// tamper evidence, verified by Omega
// ---------------------------------------------------------------------------

test('an edited entry → hash_mismatch at that index', async (t) => {
  const { dir } = await makeChain(t, 3);
  const ledger = await readLedger(dir);
  ledger.entries[1].authorization.action = 'tampered';
  await writeLedger(dir, ledger);
  const result = await verify(dir);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.index, 1);
});

test('a cut tail → length_anchor_mismatch', async (t) => {
  const { dir } = await makeChain(t, 3);
  const ledger = await readLedger(dir);
  ledger.entries.pop();
  await writeLedger(dir, ledger);
  const result = await verify(dir);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'length_anchor_mismatch');
});

test('the wrong key → the chain does not verify', async (t) => {
  const { dir } = await makeChain(t, 2);
  const result = await verify(dir, OTHER_KEY);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.index, 0);
});

test('a missing anchor → length_anchor_mismatch', async (t) => {
  const { dir } = await makeChain(t, 2);
  await rm(path.join(dir, 'audit.json.anchor'));
  const result = await verify(dir);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'length_anchor_mismatch');
});

// ---------------------------------------------------------------------------
// resuming and re-reading from disk
// ---------------------------------------------------------------------------

test('reopening continues the chain: length, next index and previousHash come from disk', async (t) => {
  const { dir, results } = await makeChain(t, 2);
  const chain = await openAuditChain({ dir, key: KEY, now: ticking(T0 + 60_000) });
  assert.equal(chain.length, 2);
  const next = await chain.append({ line: 'after restart', issue: 929, step: 'run_repro' });
  await chain.close();
  assert.equal(next.index, 2);
  assert.equal(next.entryId, `audit-000000000002-${sha256('after restart').slice(0, 12)}`);
  assert.equal(next.anchored, true);
  const ledger = await readLedger(dir);
  assert.equal(ledger.entries.length, 3);
  assert.equal(ledger.entries[2].previousHash, results[1].hash);
  assert.equal(ledger.entries[2].authorization.authorizationId, 'log-line-2');
  assert.deepEqual(await verify(dir), { ok: true, length: 3 });
});

test('an on-disk edit made while the chain is open is not overwritten by the next append', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  for (let i = 0; i < 3; i += 1) await chain.append({ line: line(i), issue: 929, step: 'run_repro' });
  const ledger = await readLedger(dir);
  ledger.entries[1].authorization.action = 'tampered';
  await writeLedger(dir, ledger);

  const next = await chain.append({ line: line(3), issue: 929, step: 'run_repro' });
  await chain.close();
  assert.equal(next.index, 3);
  const after = await readLedger(dir);
  assert.equal(after.entries.length, 4);
  assert.equal(after.entries[1].authorization.action, 'tampered');
  const result = await verify(dir);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.index, 1);
});

test('a tail cut while the chain is open: the next entry is appended unanchored and the break stays visible', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  for (let i = 0; i < 3; i += 1) await chain.append({ line: line(i), issue: 929, step: 'run_repro' });
  const ledger = await readLedger(dir);
  ledger.entries.pop();
  await writeLedger(dir, ledger);

  const next = await chain.append({ line: 'after cut', issue: 929, step: 'run_repro' });
  await chain.close();
  assert.equal(next.index, 2, 'the next index comes from the ledger on disk');
  assert.equal(next.anchored, false);
  assert.equal((await readLedger(dir)).entries.length, 3);
  const result = await verify(dir);
  assert.equal(result.ok, false);
});

test('a ledger that is not valid JSON: open rejects with an Error and writes nothing', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, AUDIT_FILE), 'not json {');
  await assert.rejects(openAuditChain({ dir, key: KEY, now: ticking() }), (error) => {
    assert.ok(error instanceof Error);
    assert.notEqual(error.code, 'EAUDITLOCKED');
    return true;
  });
  assert.equal(await readFile(path.join(dir, AUDIT_FILE), 'utf8'), 'not json {');
  assert.ok(!(await exists(path.join(dir, 'audit.json.anchor'))));
});

test('a ledger that turns invalid while open: append rejects and writes nothing', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  t.after(() => chain.close());
  await chain.append({ line: 'one', issue: 1, step: 's' });
  await writeFile(path.join(dir, AUDIT_FILE), '{ broken');
  await assert.rejects(chain.append({ line: 'two', issue: 1, step: 's' }), Error);
  assert.equal(await readFile(path.join(dir, AUDIT_FILE), 'utf8'), '{ broken');
});

// ---------------------------------------------------------------------------
// the lock
// ---------------------------------------------------------------------------

test('the lock file holds { pid, startedAt } while open and is removed by close()', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const { lock } = auditChainPaths(dir);
  const chain = await openAuditChain({ dir, key: KEY, now: () => T0, pid: 4242 });
  const held = JSON.parse(await readFile(lock, 'utf8'));
  assert.deepEqual(held, { pid: 4242, startedAt: new Date(T0).toISOString() });
  await chain.close();
  assert.ok(!(await exists(lock)));
  await chain.close(); // a second close does nothing
  assert.ok(!(await exists(lock)));
});

test('append after close rejects', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  await chain.close();
  await assert.rejects(chain.append({ line: 'late', issue: 1, step: 's' }));
  assert.equal(await exists(path.join(dir, AUDIT_FILE)) ? (await readLedger(dir)).entries.length : 0, 0);
});

test("a second live writer is refused with code 'EAUDITLOCKED' (this process is alive)", async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  const first = await openAuditChain({ dir, key: KEY, now: ticking() });
  await first.append({ line: 'one', issue: 1, step: 's' });
  // bootTime 0: the first writer's startedAt (T0, a fixed past date) counts as written after this boot.
  await assert.rejects(openAuditChain({ dir, key: KEY, now: ticking(), bootTime: 0 }), (error) => {
    assert.equal(error.code, 'EAUDITLOCKED');
    return true;
  });
  // the first writer keeps working and the lock is still its own
  const held = JSON.parse(await readFile(auditChainPaths(dir).lock, 'utf8'));
  assert.equal(held.pid, process.pid);
  await first.append({ line: 'two', issue: 1, step: 's' });
  await first.close();

  const again = await openAuditChain({ dir, key: KEY, now: ticking() });
  assert.equal(again.length, 2);
  await again.close();
  assert.deepEqual(await verify(dir), { ok: true, length: 2 });
});

test("a lock naming a live process (injected isProcessAlive) is refused with 'EAUDITLOCKED' and left alone", async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  const body = `${JSON.stringify({ pid: 31337, startedAt: '2026-12-18T00:00:00.000Z' })}\n`;
  await writeFile(lock, body);
  const asked = [];
  await assert.rejects(
    // bootTime 0: the holder's startedAt (2026-12-18) counts as written after this boot, so only isProcessAlive decides.
    openAuditChain({ dir, key: KEY, now: ticking(), bootTime: 0, isProcessAlive: (pid) => { asked.push(pid); return true; } }),
    (error) => {
      assert.equal(error.code, 'EAUDITLOCKED');
      return true;
    },
  );
  assert.ok(asked.includes(31337));
  assert.equal(await readFile(lock, 'utf8'), body);
});

test('a stale lock from a dead pid is taken over', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  await writeFile(lock, `${JSON.stringify({ pid: 999999, startedAt: '2026-12-18T00:00:00.000Z' })}\n`);
  const asked = [];
  const chain = await openAuditChain({
    dir,
    key: KEY,
    now: () => T0,
    pid: 4242,
    bootTime: 0, // the holder's startedAt counts as after boot, so the dead pid is what makes it stale
    isProcessAlive: (pid) => { asked.push(pid); return false; },
  });
  assert.ok(asked.includes(999999));
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), { pid: 4242, startedAt: new Date(T0).toISOString() });
  const result = await chain.append({ line: 'after takeover', issue: 1, step: 's' });
  assert.equal(result.index, 0);
  await chain.close();
  assert.ok(!(await exists(lock)));
  assert.deepEqual(await verify(dir), { ok: true, length: 1 });
});

test("an unreadable lock file is refused with 'EAUDITLOCKED'", async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  for (const garbage of ['not json', JSON.stringify({ pid: 'abc' }), JSON.stringify({ pid: -1 }), '']) {
    await writeFile(lock, garbage);
    await assert.rejects(
      openAuditChain({ dir, key: KEY, now: ticking(), isProcessAlive: () => false }),
      (error) => {
        assert.equal(error.code, 'EAUDITLOCKED', `lock body ${JSON.stringify(garbage)}`);
        return true;
      },
    );
  }
});

// ---------------------------------------------------------------------------
// input validation
// ---------------------------------------------------------------------------

const BAD_OPEN = [
  ['dir is empty', { dir: '' }],
  ['dir is a number', { dir: 5 }],
  ['key is missing', { key: undefined }],
  ['key is too short', { key: 'short' }],
  ['key is a number', { key: 1234567890123456 }],
  ['now is not a function', { now: 0 }],
  ['principalId is empty', { principalId: '' }],
  ['principalId is a number', { principalId: 7 }],
  ['pid is a string', { pid: '4242' }],
  ['pid is fractional', { pid: 1.5 }],
  ['isProcessAlive is not a function', { isProcessAlive: true }],
  ['bootTime is a string', { bootTime: '0' }],
  ['bootTime is NaN', { bootTime: NaN }],
];

for (const [name, overrides] of BAD_OPEN) {
  test(`openAuditChain rejects with TypeError and creates nothing when ${name}`, async (t) => {
    const root = await tempRoot(t);
    const dir = path.join(root, 'never', 'created');
    const input = { dir, key: KEY, now: ticking(), ...overrides };
    await assert.rejects(openAuditChain(input), TypeError);
    assert.ok(!(await exists(path.join(root, 'never'))), 'nothing is created');
    assert.deepEqual(await readdir(root), []);
  });
}

const BAD_APPEND = [
  ['line is empty', { line: '' }],
  ['line is a number', { line: 5 }],
  ['line is missing', { line: undefined }],
  ['issue is 0', { issue: 0 }],
  ['issue is negative', { issue: -1 }],
  ['issue is fractional', { issue: 1.5 }],
  ['issue is a string', { issue: '929' }],
  ['issue is undefined', { issue: undefined }],
  ['step is empty', { step: '' }],
  ['step contains a space', { step: 'run repro' }],
  ['step contains a tab', { step: 'run\trepro' }],
  ['step is a number', { step: 3 }],
];

for (const [name, overrides] of BAD_APPEND) {
  test(`append rejects with TypeError and writes nothing when ${name}`, async (t) => {
    const root = await tempRoot(t);
    const dir = path.join(root, 'chain');
    const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
    t.after(() => chain.close());
    await chain.append({ line: 'good', issue: 1, step: 'ok' });
    const before = await readFile(path.join(dir, AUDIT_FILE), 'utf8');
    await assert.rejects(chain.append({ line: 'x', issue: 1, step: 'ok', ...overrides }), TypeError);
    assert.equal(await readFile(path.join(dir, AUDIT_FILE), 'utf8'), before);
    const next = await chain.append({ line: 'good again', issue: 2, step: 'ok' });
    assert.equal(next.index, 1);
  });
}

// ---------------------------------------------------------------------------
// takeLock
// ---------------------------------------------------------------------------

const DEAD_PID = 999999;
const BEFORE_BOOT = '2026-12-18T00:00:00.000Z';
const BOOT = Date.UTC(2026, 11, 19);

async function lockDir(t) {
  const root = await tempRoot(t);
  const dir = path.join(root, 'state dir');
  await mkdir(dir, { recursive: true });
  return { dir, lock: path.join(dir, 'night.lock') };
}

const holder = (pid, startedAt) => `${JSON.stringify({ pid, startedAt })}\n`;

function isLocked(error, pid) {
  assert.equal(error.code, 'EAUDITLOCKED', String(error));
  if (pid !== undefined) assert.equal(error.pid, pid);
  return true;
}

async function staleLeftovers(dir) {
  return (await readdir(dir)).filter((name) => name.includes('.stale-'));
}

/** Replaces process.kill for one test: each pid named in `codes` throws an Error with that code. */
function fakeKill(t, codes) {
  const original = process.kill;
  const seen = [];
  process.kill = (pid, signal) => {
    if (Object.hasOwn(codes, pid)) {
      seen.push({ pid, signal });
      const error = new Error(`kill ${codes[pid]}`);
      error.code = codes[pid];
      throw error;
    }
    return original.call(process, pid, signal);
  };
  t.after(() => { process.kill = original; });
  return seen;
}

test('takeLock creates the lock with { pid, startedAt } and a newline; release() removes it once', async (t) => {
  const { dir, lock } = await lockDir(t);
  const held = await takeLock({ lock, pid: 4242, now: () => T0 });
  assert.equal(held.file, lock);
  assert.equal(held.pid, 4242);
  assert.equal(held.startedAt, new Date(T0).toISOString());
  assert.equal(typeof held.release, 'function');
  assert.equal(await readFile(lock, 'utf8'), holder(4242, new Date(T0).toISOString()));
  await held.release();
  assert.ok(!(await exists(lock)));
  // later calls do nothing, even when someone else now holds the lock
  const other = await takeLock({ lock, pid: 5151, now: () => T0 });
  await held.release();
  assert.ok(await exists(lock), 'a second release() does not remove the next holder\'s lock');
  assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, 5151);
  await other.release();
  assert.deepEqual(await readdir(dir), []);
});

test('takeLock defaults: this process, the real clock', async (t) => {
  const { lock } = await lockDir(t);
  const before = Date.now();
  const held = await takeLock({ lock });
  t.after(() => held.release());
  assert.equal(held.pid, process.pid);
  const started = Date.parse(held.startedAt);
  assert.ok(started >= before - 1000 && started <= Date.now() + 1000, held.startedAt);
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), { pid: process.pid, startedAt: held.startedAt });
});

test('takeLock: release() with the file already gone is fine', async (t) => {
  const { lock } = await lockDir(t);
  const held = await takeLock({ lock, pid: 4242, now: () => T0 });
  await rm(lock);
  await held.release();
  await held.release();
  assert.ok(!(await exists(lock)));
});

test('takeLock: a live holder whose startedAt is after boot is refused with its pid; the file is left alone', async (t) => {
  const { lock } = await lockDir(t);
  const body = holder(31337, new Date(BOOT + 60_000).toISOString());
  await writeFile(lock, body);
  const asked = [];
  await assert.rejects(
    takeLock({ lock, pid: 4242, now: () => BOOT + 120_000, bootTime: BOOT, isProcessAlive: (pid) => { asked.push(pid); return true; } }),
    (error) => isLocked(error, 31337),
  );
  assert.ok(asked.includes(31337));
  assert.equal(await readFile(lock, 'utf8'), body);
});

test('takeLock: a holder that started exactly at bootTime counts as after boot (alive)', async (t) => {
  const { lock } = await lockDir(t);
  const body = holder(31337, new Date(BOOT).toISOString());
  await writeFile(lock, body);
  await assert.rejects(
    takeLock({ lock, pid: 4242, now: () => BOOT + 1, bootTime: BOOT, isProcessAlive: () => true }),
    (error) => isLocked(error, 31337),
  );
  assert.equal(await readFile(lock, 'utf8'), body);
});

test('takeLock: this live process holding the lock (default isProcessAlive and bootTime) is refused', async (t) => {
  const { lock } = await lockDir(t);
  const held = await takeLock({ lock });
  t.after(() => held.release());
  const body = await readFile(lock, 'utf8');
  await assert.rejects(takeLock({ lock }), (error) => isLocked(error, process.pid));
  await assert.rejects(takeLock({ lock, pid: 4242 }), (error) => isLocked(error, process.pid));
  assert.equal(await readFile(lock, 'utf8'), body);
});

test('takeLock: a holder written before this boot is taken over even when isProcessAlive says alive', async (t) => {
  const { dir, lock } = await lockDir(t);
  await writeFile(lock, holder(process.pid, BEFORE_BOOT));
  const held = await takeLock({ lock, pid: 4242, now: () => BOOT + 1000, bootTime: BOOT, isProcessAlive: () => true });
  assert.equal(held.pid, 4242);
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), { pid: 4242, startedAt: new Date(BOOT + 1000).toISOString() });
  assert.deepEqual(await staleLeftovers(dir), []);
  await held.release();
  assert.deepEqual(await readdir(dir), []);
});

test('takeLock: a holder written before the real boot is taken over with the default bootTime', async (t) => {
  const { dir, lock } = await lockDir(t);
  // epoch 1000 ms is before any real boot; this process is alive, so only the boot rule makes it stale
  await writeFile(lock, holder(process.pid, new Date(1000).toISOString()));
  const held = await takeLock({ lock, pid: 4242 });
  assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, 4242);
  await held.release();
  assert.deepEqual(await readdir(dir), []);
});

test('takeLock: a dead pid (isProcessAlive false) is taken over; no .stale- file is left', async (t) => {
  const { dir, lock } = await lockDir(t);
  await writeFile(lock, holder(DEAD_PID, new Date(BOOT + 5000).toISOString()));
  const asked = [];
  const held = await takeLock({
    lock, pid: 4242, now: () => BOOT + 9000, bootTime: BOOT, isProcessAlive: (pid) => { asked.push(pid); return false; },
  });
  assert.ok(asked.includes(DEAD_PID));
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), { pid: 4242, startedAt: new Date(BOOT + 9000).toISOString() });
  assert.deepEqual(await staleLeftovers(dir), []);
  await held.release();
});

test('takeLock: the default isProcessAlive counts EPERM (another user\'s process) as dead', async (t) => {
  const { dir, lock } = await lockDir(t);
  const otherUserPid = 777001;
  await writeFile(lock, holder(otherUserPid, new Date(BOOT + 5000).toISOString()));
  const seen = fakeKill(t, { [otherUserPid]: 'EPERM' });
  const held = await takeLock({ lock, pid: 4242, now: () => BOOT + 9000, bootTime: BOOT });
  assert.ok(seen.some((s) => s.pid === otherUserPid && s.signal === 0), JSON.stringify(seen));
  assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, 4242);
  assert.deepEqual(await staleLeftovers(dir), []);
  await held.release();
});

test('takeLock: the default isProcessAlive counts ESRCH (no such process) as dead', async (t) => {
  const { lock } = await lockDir(t);
  await writeFile(lock, holder(DEAD_PID, new Date(BOOT + 5000).toISOString()));
  fakeKill(t, { [DEAD_PID]: 'ESRCH' });
  const held = await takeLock({ lock, pid: 4242, now: () => BOOT + 9000, bootTime: BOOT });
  assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, 4242);
  await held.release();
});

test("takeLock: an unreadable lock is refused with 'EAUDITLOCKED' and left alone", async (t) => {
  const { dir, lock } = await lockDir(t);
  for (const garbage of ['not json', '', '{}', JSON.stringify({ pid: 'abc' }), JSON.stringify({ pid: -1 }), JSON.stringify({ pid: 1.5 }), JSON.stringify({ pid: 0 }), 'null', '[1]']) {
    await writeFile(lock, garbage);
    await assert.rejects(
      takeLock({ lock, pid: 4242, now: () => BOOT + 1, bootTime: BOOT, isProcessAlive: () => false }),
      (error) => {
        assert.equal(error.code, 'EAUDITLOCKED', `lock body ${JSON.stringify(garbage)}`);
        return true;
      },
    );
    assert.equal(await readFile(lock, 'utf8'), garbage, 'the unreadable file is left alone');
  }
  assert.deepEqual(await staleLeftovers(dir), []);
});

test('takeLock: a missing folder is an fs error that passes through (not EAUDITLOCKED)', async (t) => {
  const root = await tempRoot(t);
  const lock = path.join(root, 'no such dir', 'night.lock');
  await assert.rejects(takeLock({ lock, pid: 4242, now: () => T0 }), (error) => {
    assert.notEqual(error.code, 'EAUDITLOCKED');
    assert.equal(error.code, 'ENOENT');
    return true;
  });
  assert.ok(!(await exists(path.join(root, 'no such dir'))));
});

test('takeLock: two openers racing on one dead lock give exactly one holder and one EAUDITLOCKED', async (t) => {
  const { dir, lock } = await lockDir(t);
  // Only DEAD_PID is dead; the racers' own pids are alive, so the loser never takes the winner's fresh lock over.
  const isProcessAlive = (pid) => pid !== DEAD_PID;
  const now = () => BOOT + 10_000;
  for (let round = 0; round < 40; round += 1) {
    await writeFile(lock, holder(DEAD_PID, new Date(BOOT + 1000).toISOString()));
    const pids = [1000 + round * 2, 1001 + round * 2];
    const settled = await Promise.allSettled(pids.map((pid) => takeLock({ lock, pid, now, bootTime: BOOT, isProcessAlive })));
    const won = settled.filter((s) => s.status === 'fulfilled');
    const lost = settled.filter((s) => s.status === 'rejected');
    assert.equal(won.length, 1, `round ${round}: ${JSON.stringify(settled.map((s) => s.status))}`);
    assert.equal(lost.length, 1, `round ${round}`);
    assert.equal(lost[0].reason.code, 'EAUDITLOCKED', `round ${round}: ${lost[0].reason}`);
    const winner = won[0].value;
    assert.ok(pids.includes(winner.pid));
    assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), { pid: winner.pid, startedAt: winner.startedAt }, `round ${round}`);
    assert.deepEqual(await staleLeftovers(dir), [], `round ${round}: no .stale- file is left`);
    await winner.release();
    assert.deepEqual(await readdir(dir), [], `round ${round}`);
  }
});

test('takeLock: two openers racing on no lock at all give one holder and one EAUDITLOCKED', async (t) => {
  const { lock } = await lockDir(t);
  for (let round = 0; round < 10; round += 1) {
    const settled = await Promise.allSettled([1, 2].map((pid) => takeLock({ lock, pid, now: () => BOOT + 1, bootTime: BOOT, isProcessAlive: () => true })));
    const won = settled.filter((s) => s.status === 'fulfilled');
    assert.equal(won.length, 1);
    assert.equal(settled.find((s) => s.status === 'rejected').reason.code, 'EAUDITLOCKED');
    await won[0].value.release();
  }
});

for (const [name, overrides] of [
  ['lock is empty', { lock: '' }],
  ['lock is a number', { lock: 5 }],
  ['lock is missing', { lock: undefined }],
  ['pid is 0', { pid: 0 }],
  ['pid is a string', { pid: '4242' }],
  ['pid is fractional', { pid: 1.5 }],
  ['now is not a function', { now: 0 }],
  ['isProcessAlive is not a function', { isProcessAlive: true }],
  ['bootTime is a string', { bootTime: '0' }],
  ['bootTime is NaN', { bootTime: NaN }],
]) {
  test(`takeLock rejects with TypeError and creates nothing when ${name}`, async (t) => {
    const { dir, lock } = await lockDir(t);
    await assert.rejects(takeLock({ lock, pid: 4242, now: () => T0, ...overrides }), TypeError);
    assert.deepEqual(await readdir(dir), []);
  });
}

// ---------------------------------------------------------------------------
// openAuditChain uses takeLock: bootTime and isProcessAlive
// ---------------------------------------------------------------------------

test('openAuditChain takes over a lock written before boot, even by a live pid', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  await writeFile(lock, holder(process.pid, BEFORE_BOOT));
  const chain = await openAuditChain({ dir, key: KEY, now: () => BOOT + 1000, pid: 4242, bootTime: BOOT, isProcessAlive: () => true });
  assert.deepEqual(JSON.parse(await readFile(lock, 'utf8')), { pid: 4242, startedAt: new Date(BOOT + 1000).toISOString() });
  await chain.append({ line: 'after boot takeover', issue: 1, step: 's' });
  await chain.close();
  assert.ok(!(await exists(lock)));
  assert.deepEqual(await staleLeftovers(dir), []);
  assert.deepEqual(await verify(dir), { ok: true, length: 1 });
});

test('openAuditChain refuses a live after-boot holder with its pid', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  const body = holder(31337, new Date(BOOT + 1000).toISOString());
  await writeFile(lock, body);
  await assert.rejects(
    openAuditChain({ dir, key: KEY, now: () => BOOT + 2000, bootTime: BOOT, isProcessAlive: () => true }),
    (error) => isLocked(error, 31337),
  );
  assert.equal(await readFile(lock, 'utf8'), body);
});

test('openAuditChain with the default isProcessAlive takes over an EPERM holder', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  await writeFile(lock, holder(777002, new Date(BOOT + 1000).toISOString()));
  fakeKill(t, { 777002: 'EPERM' });
  const chain = await openAuditChain({ dir, key: KEY, now: () => BOOT + 2000, pid: 4242, bootTime: BOOT });
  assert.equal(JSON.parse(await readFile(lock, 'utf8')).pid, 4242);
  await chain.close();
});

test('openAuditChain: two openers racing on a dead lock give one chain and one EAUDITLOCKED', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain');
  await mkdir(dir, { recursive: true });
  const { lock } = auditChainPaths(dir);
  for (let round = 0; round < 10; round += 1) {
    await writeFile(lock, holder(DEAD_PID, new Date(BOOT + 1000).toISOString()));
    const settled = await Promise.allSettled([1, 2].map((pid) => openAuditChain({
      dir, key: KEY, now: () => BOOT + 2000, pid: pid + round * 2, bootTime: BOOT, isProcessAlive: (p) => p !== DEAD_PID,
    })));
    const won = settled.filter((s) => s.status === 'fulfilled');
    assert.equal(won.length, 1, `round ${round}`);
    assert.equal(settled.find((s) => s.status === 'rejected').reason.code, 'EAUDITLOCKED');
    await won[0].value.close();
    assert.deepEqual(await staleLeftovers(dir), []);
  }
});
