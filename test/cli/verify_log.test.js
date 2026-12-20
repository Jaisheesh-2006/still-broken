import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditDir, nightLogFile, parseVerifyLogArgs, verifyLog } from '../../src/cli/verify_log.js';
import { openAuditChain } from '../../src/tools/audit_chain.js';
import { createNightLog } from '../../src/workflow/events.js';

const KEY = 'verify-log-test-key-0123456789';
const T0 = Date.UTC(2026, 11, 19, 1, 0, 0);
const NIGHT = 'night-2026-12-19';
const NOT_CHECKED = 'log not checked: no log file given, chain only';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

async function tempRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken verify-log-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function ticking(start = T0) {
  let ms = start - 1000;
  return () => {
    ms += 1000;
    return ms;
  };
}

async function makeChain(t, count = 3) {
  const root = await tempRoot(t);
  const dir = auditDir(root, 'night-2026-12-19');
  const chain = await openAuditChain({ dir, key: KEY, now: ticking() });
  const results = [];
  for (let i = 0; i < count; i += 1) {
    results.push(await chain.append({ line: `line ${i}`, issue: 929, step: 'run_repro' }));
  }
  await chain.close();
  return { root, dir, results, file: path.join(dir, 'audit.json') };
}

/**
 * A real night: the audit chain at auditDir(root, NIGHT) and the readable log at nightLogFile(root, NIGHT), both written
 * by createNightLog (appendLog + the chain), as the night writes them.
 */
async function makeNight(t, count = 3) {
  const root = await tempRoot(t);
  const dir = auditDir(root, NIGHT);
  const now = ticking();
  const chain = await openAuditChain({ dir, key: KEY, now });
  const log = createNightLog({ runsDir: path.join(root, 'runs'), nightId: NIGHT, chain, now });
  const written = [];
  for (let i = 0; i < count; i += 1) {
    written.push(await log.write({ issue: 929 + i, step: 'judge', result: `still_broken fails_today [attempt ${i + 1}]`, costUsd: 0.01 * i }));
  }
  await chain.close();
  const logFile = nightLogFile(root, NIGHT);
  return { root, dir, logFile, written, file: path.join(dir, 'audit.json') };
}

/** The log's lines as the contract splits them, and a writer that joins them back. */
async function readLogLines(logFile) {
  const text = await readFile(logFile, 'utf8');
  assert.ok(text.endsWith('\n'));
  return text.slice(0, -1).split('\n');
}

async function writeLogLines(logFile, lines) {
  await writeFile(logFile, `${lines.join('\n')}\n`);
}

async function readLedger(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

async function writeLedger(file, ledger) {
  await writeFile(file, `${JSON.stringify(ledger, null, 2)}\n`);
}

/** Every file under dir with its bytes, to prove nothing is written. */
async function snapshot(dir) {
  const out = {};
  for (const name of (await readdir(dir)).sort()) out[name] = (await readFile(path.join(dir, name))).toString('base64');
  return out;
}

function printer() {
  const lines = [];
  return { lines, print: (l) => lines.push(l) };
}

/** A fake Store class that records how it was built and returns `verification`. */
function fakeStore(verification) {
  const calls = [];
  class Store {
    constructor(file, key) {
      calls.push({ file, key });
    }

    async verifyChain() {
      calls.push('verifyChain');
      return verification;
    }
  }
  return { Store, calls };
}

async function dirWithLedger(t) {
  const root = await tempRoot(t);
  const dir = path.join(root, 'chain dir');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'audit.json'), '{"version":1,"entries":[]}\n');
  return dir;
}

// ---------------------------------------------------------------------------
// auditDir
// ---------------------------------------------------------------------------

test('auditDir is <root>/runs/audit/<nightId>', () => {
  assert.equal(auditDir('C:/repo', 'night-2026-12-19'), path.join('C:/repo', 'runs', 'audit', 'night-2026-12-19'));
  assert.equal(auditDir('/tmp/a b', 'A.b_c-1'), path.join('/tmp/a b', 'runs', 'audit', 'A.b_c-1'));
  assert.equal(auditDir('.', '7'), path.join('.', 'runs', 'audit', '7'));
});

test('auditDir and nightLogFile accept a 64-character nightId', () => {
  const id = 'n'.repeat(64);
  assert.equal(auditDir('C:/repo', id), path.join('C:/repo', 'runs', 'audit', id));
  assert.equal(nightLogFile('C:/repo', id), path.join('C:/repo', 'runs', `${id}.log`));
});

for (const bad of ['', '-night', '.night', '_night', 'a b', 'a/b', 'a\\b', '../x', 'night!', 'n'.repeat(65), 5, null, undefined]) {
  test(`auditDir throws TypeError for nightId ${JSON.stringify(bad)}`, () => {
    assert.throws(() => auditDir('C:/repo', bad), TypeError);
  });
}

// ---------------------------------------------------------------------------
// nightLogFile
// ---------------------------------------------------------------------------

test('nightLogFile is <root>/runs/<nightId>.log', () => {
  assert.equal(nightLogFile('C:/repo', 'night-2026-12-19'), path.join('C:/repo', 'runs', 'night-2026-12-19.log'));
  assert.equal(nightLogFile('/tmp/a b', 'A.b_c-1'), path.join('/tmp/a b', 'runs', 'A.b_c-1.log'));
});

test('nightLogFile is where createNightLog / appendLog write the night log', async (t) => {
  const { root, written } = await makeNight(t, 1);
  assert.equal(written[0].file, nightLogFile(root, NIGHT));
});

for (const bad of ['', '-night', '.night', 'a b', 'a/b', '../x', 'n'.repeat(65), 5, null, undefined]) {
  test(`nightLogFile throws TypeError for nightId ${JSON.stringify(bad)}`, () => {
    assert.throws(() => nightLogFile('C:/repo', bad), TypeError);
  });
}

// ---------------------------------------------------------------------------
// parseVerifyLogArgs
// ---------------------------------------------------------------------------

test('parseVerifyLogArgs: a nightId', () => {
  assert.deepEqual(parseVerifyLogArgs(['night-2026-12-19']), { ok: true, options: { nightId: 'night-2026-12-19', dir: null, log: null } });
});

test('parseVerifyLogArgs: --dir <path>', () => {
  assert.deepEqual(parseVerifyLogArgs(['--dir', 'C:/tmp/chain']), { ok: true, options: { nightId: null, dir: 'C:/tmp/chain', log: null } });
});

test('parseVerifyLogArgs: the contract example --dir <path> --log <file>', () => {
  assert.deepEqual(parseVerifyLogArgs(['--dir', 'C:/tmp/chain', '--log', 'C:/tmp/n.log']), {
    ok: true,
    options: { nightId: null, dir: 'C:/tmp/chain', log: 'C:/tmp/n.log' },
  });
});

test('parseVerifyLogArgs: --log before --dir, with spaces in the path', () => {
  assert.deepEqual(parseVerifyLogArgs(['--log', 'C:/my logs/n.log', '--dir', 'C:/my files/chain']), {
    ok: true,
    options: { nightId: null, dir: 'C:/my files/chain', log: 'C:/my logs/n.log' },
  });
});

test('parseVerifyLogArgs: --log with a nightId and no --dir → --log needs --dir', () => {
  assert.deepEqual(parseVerifyLogArgs(['night-1', '--log', 'C:/tmp/n.log']), { ok: false, error: '--log needs --dir' });
});

test('parseVerifyLogArgs: --dir with spaces in the path', () => {
  assert.deepEqual(parseVerifyLogArgs(['--dir', 'C:/my files/chain']), {
    ok: true,
    options: { nightId: null, dir: 'C:/my files/chain', log: null },
  });
});

test('parseVerifyLogArgs: a nightId of 64 characters is the limit', () => {
  const id = 'n'.repeat(64);
  assert.deepEqual(parseVerifyLogArgs([id]), { ok: true, options: { nightId: id, dir: null, log: null } });
});

test('parseVerifyLogArgs: nothing given', () => {
  assert.deepEqual(parseVerifyLogArgs([]), { ok: false, error: 'give a nightId or --dir <path>' });
});

for (const [name, argv] of [
  ['both a nightId and --dir', ['night-1', '--dir', 'C:/tmp/chain']],
  ['both --dir and a nightId', ['--dir', 'C:/tmp/chain', 'night-1']],
  ['two positionals', ['night-1', 'night-2']],
  ['--dir without a value', ['--dir']],
  ['--log without a value', ['--dir', 'C:/tmp/chain', '--log']],
  ['--log alone', ['--log', 'C:/tmp/n.log']],
  ['--log with a nightId', ['night-1', '--log', 'C:/tmp/n.log']],
  ['an unknown flag', ['--verbose']],
  ['an unknown flag with a nightId', ['--verbose', 'night-1']],
  ['an invalid nightId (path traversal)', ['../x']],
  ['an invalid nightId (space)', ['night 1']],
  ['an invalid nightId (leading dot)', ['.hidden']],
  ['a nightId of 65 characters', ['n'.repeat(65)]],
]) {
  test(`parseVerifyLogArgs fails for ${name}`, () => {
    const result = parseVerifyLogArgs(argv);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.length > 0);
    assert.deepEqual(Object.keys(result).sort(), ['error', 'ok']);
  });
}

// ---------------------------------------------------------------------------
// verifyLog with an injected Store (exact output)
// ---------------------------------------------------------------------------

test('valid, no logFile → exit 0, log null, the valid line then the not-checked line; the Store gets <dir>/audit.json and the key bytes', async (t) => {
  const dir = await dirWithLedger(t);
  const { Store, calls } = fakeStore({ ok: true, length: 42 });
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, print, Store });
  const file = path.join(dir, 'audit.json');
  assert.deepEqual(result, { exitCode: 0, ok: true, length: 42, firstBreak: null, log: null, error: null });
  assert.deepEqual(lines, [`audit chain valid: 42 entries (${file})`, NOT_CHECKED]);
  assert.equal(calls[0].file, file);
  assert.ok(Buffer.isBuffer(calls[0].key));
  assert.ok(calls[0].key.equals(Buffer.from(KEY, 'utf8')));
  assert.ok(calls.includes('verifyChain'));
});

test('invalid → exit 1, firstBreak is the Store\'s, and the INVALID line', async (t) => {
  const dir = await dirWithLedger(t);
  const firstBreak = { index: 1, entryId: 'audit-000000000001-abcdefabcdef', reason: 'hash_mismatch', message: 'entry 1 was edited' };
  const { Store } = fakeStore({ ok: false, length: 3, firstBreak });
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, print, Store });
  assert.deepEqual(result, { exitCode: 1, ok: false, length: 3, firstBreak, log: null, error: null });
  assert.deepEqual(lines, [
    'audit chain INVALID: 3 entries; first break at index 1 (audit-000000000001-abcdefabcdef): hash_mismatch: entry 1 was edited',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('a Buffer key is accepted', async (t) => {
  const dir = await dirWithLedger(t);
  const { Store, calls } = fakeStore({ ok: true, length: 0 });
  const { print } = printer();
  const result = await verifyLog({ dir, key: Buffer.from(KEY, 'utf8'), print, Store });
  assert.equal(result.exitCode, 0);
  assert.ok(calls[0].key.equals(Buffer.from(KEY, 'utf8')));
});

for (const [name, key, error] of [
  ['undefined key', undefined, 'missing_key'],
  ['null key', null, 'missing_key'],
  ["'' key", '', 'missing_key'],
  ['15-byte key', '0123456789abcde', 'bad_key'],
  ['short Buffer key', Buffer.alloc(8, 1), 'bad_key'],
  ['number key', 1234567890123456, 'bad_key'],
]) {
  test(`misconfigured: ${name} → exit 2, error ${error}, Store not called`, async (t) => {
    const dir = await dirWithLedger(t);
    const { Store, calls } = fakeStore({ ok: true, length: 1 });
    const { lines, print } = printer();
    const result = await verifyLog({ dir, key, print, Store });
    assert.deepEqual(result, { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error });
    assert.deepEqual(lines, [`error: ${error}`]);
    assert.deepEqual(calls, []);
  });
}

test('misconfigured: dir not a non-empty string → missing_dir', async () => {
  for (const dir of ['', undefined, null, 5]) {
    const { Store, calls } = fakeStore({ ok: true, length: 1 });
    const { lines, print } = printer();
    const result = await verifyLog({ dir, key: KEY, print, Store });
    assert.deepEqual(result, { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error: 'missing_dir' }, `dir ${dir}`);
    assert.deepEqual(lines, ['error: missing_dir']);
    assert.deepEqual(calls, []);
  }
});

test('misconfigured: dir does not exist → missing_dir', async (t) => {
  const root = await tempRoot(t);
  const { Store, calls } = fakeStore({ ok: true, length: 1 });
  const { lines, print } = printer();
  const result = await verifyLog({ dir: path.join(root, 'no such night'), key: KEY, print, Store });
  assert.deepEqual(result, { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error: 'missing_dir' });
  assert.deepEqual(lines, ['error: missing_dir']);
  assert.deepEqual(calls, []);
});

test('misconfigured: no audit.json in dir → missing_ledger', async (t) => {
  const root = await tempRoot(t);
  const dir = path.join(root, 'empty night');
  await mkdir(dir);
  const { Store, calls } = fakeStore({ ok: true, length: 1 });
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, print, Store });
  assert.deepEqual(result, { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error: 'missing_ledger' });
  assert.deepEqual(lines, ['error: missing_ledger']);
  assert.deepEqual(calls, []);
  assert.deepEqual(await readdir(dir), [], 'nothing is written');
});

test('misconfigured: logFile given but not a non-empty string → missing_log', async (t) => {
  const dir = await dirWithLedger(t);
  for (const logFile of ['', 5, {}]) {
    const { Store, calls } = fakeStore({ ok: true, length: 0 });
    const { lines, print } = printer();
    const result = await verifyLog({ dir, key: KEY, logFile, print, Store });
    assert.deepEqual(result, { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error: 'missing_log' }, JSON.stringify(logFile));
    assert.deepEqual(lines, ['error: missing_log']);
    assert.deepEqual(calls, []);
  }
});

test('misconfigured: no such log file → missing_log, nothing written', async (t) => {
  const dir = await dirWithLedger(t);
  const logFile = path.join(path.dirname(dir), 'no such night.log');
  const { Store, calls } = fakeStore({ ok: true, length: 0 });
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, logFile, print, Store });
  assert.deepEqual(result, { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error: 'missing_log' });
  assert.deepEqual(lines, ['error: missing_log']);
  assert.deepEqual(calls, []);
  assert.deepEqual((await readdir(path.dirname(dir))).sort(), ['chain dir']);
});

test('misconfigured: the earlier errors win over missing_log (key, dir, ledger, then log)', async (t) => {
  const dir = await dirWithLedger(t);
  const noLog = path.join(dir, 'nope.log');
  const { print } = printer();
  assert.equal((await verifyLog({ dir, key: undefined, logFile: noLog, print })).error, 'missing_key');
  assert.equal((await verifyLog({ dir, key: 'short', logFile: noLog, print })).error, 'bad_key');
  assert.equal((await verifyLog({ dir: path.join(dir, 'missing'), key: KEY, logFile: noLog, print })).error, 'missing_dir');
  const empty = path.join(path.dirname(dir), 'empty');
  await mkdir(empty);
  assert.equal((await verifyLog({ dir: empty, key: KEY, logFile: noLog, print })).error, 'missing_ledger');
});

test('a null logFile means no log: chain only', async (t) => {
  const dir = await dirWithLedger(t);
  const { Store } = fakeStore({ ok: true, length: 2 });
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, logFile: null, print, Store });
  assert.equal(result.exitCode, 0);
  assert.equal(result.log, null);
  assert.deepEqual(lines, [`audit chain valid: 2 entries (${path.join(dir, 'audit.json')})`, NOT_CHECKED]);
});

test('print defaults to console.log', async (t) => {
  const dir = await dirWithLedger(t);
  const { Store } = fakeStore({ ok: true, length: 2 });
  const logged = [];
  t.mock.method(console, 'log', (...args) => { logged.push(args.join(' ')); });
  const result = await verifyLog({ dir, key: KEY, Store });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(logged, [`audit chain valid: 2 entries (${path.join(dir, 'audit.json')})`, NOT_CHECKED]);
});

// ---------------------------------------------------------------------------
// verifyLog end to end with Omega's FileOmegaAuditLogStore (the default)
// ---------------------------------------------------------------------------

test('end to end: a valid chain → exit 0, and nothing is written', async (t) => {
  const { dir, file } = await makeChain(t, 3);
  const before = await snapshot(dir);
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, print });
  assert.deepEqual(result, { exitCode: 0, ok: true, length: 3, firstBreak: null, log: null, error: null });
  assert.deepEqual(lines, [`audit chain valid: 3 entries (${file})`, NOT_CHECKED]);
  assert.deepEqual(await snapshot(dir), before);
});

test('end to end: an edited entry → exit 1, hash_mismatch at that index, nothing written', async (t) => {
  const { dir, file, results } = await makeChain(t, 3);
  const ledger = await readLedger(file);
  ledger.entries[1].authorization.action = 'tampered';
  await writeLedger(file, ledger);
  const before = await snapshot(dir);
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, print });
  assert.equal(result.exitCode, 1);
  assert.equal(result.ok, false);
  assert.equal(result.length, 3);
  assert.equal(result.error, null);
  assert.equal(result.firstBreak.index, 1);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.entryId, results[1].entryId);
  assert.equal(typeof result.firstBreak.message, 'string');
  const b = result.firstBreak;
  assert.deepEqual(lines, [
    `audit chain INVALID: 3 entries; first break at index ${b.index} (${b.entryId}): ${b.reason}: ${b.message}`,
  ]);
  assert.deepEqual(await snapshot(dir), before);
});

test('end to end: a cut tail → length_anchor_mismatch at the ledger length, naming the anchored head', async (t) => {
  const { dir, file, results } = await makeChain(t, 3);
  const ledger = await readLedger(file);
  ledger.entries.pop();
  await writeLedger(file, ledger);
  const { print } = printer();
  const result = await verifyLog({ dir, key: KEY, print });
  assert.equal(result.exitCode, 1);
  assert.equal(result.firstBreak.reason, 'length_anchor_mismatch');
  assert.equal(result.firstBreak.index, 2);
  assert.equal(result.firstBreak.entryId, results[2].entryId);
});

test('end to end: a removed middle entry → previous_hash_mismatch', async (t) => {
  const { dir, file } = await makeChain(t, 4);
  const ledger = await readLedger(file);
  ledger.entries.splice(1, 1);
  await writeLedger(file, ledger);
  const { print } = printer();
  const result = await verifyLog({ dir, key: KEY, print });
  assert.equal(result.exitCode, 1);
  assert.equal(result.firstBreak.reason, 'previous_hash_mismatch');
  assert.equal(result.firstBreak.index, 1);
});

test('end to end: a missing anchor → length_anchor_mismatch at the ledger length', async (t) => {
  const { dir, file } = await makeChain(t, 2);
  await rm(`${file}.anchor`);
  const { print } = printer();
  const result = await verifyLog({ dir, key: KEY, print });
  assert.equal(result.exitCode, 1);
  assert.equal(result.firstBreak.reason, 'length_anchor_mismatch');
  assert.equal(result.firstBreak.index, 2);
});

test('end to end: the wrong key → hash_mismatch at index 0', async (t) => {
  const { dir } = await makeChain(t, 2);
  const { print } = printer();
  const result = await verifyLog({ dir, key: 'a-completely-different-key-123', print });
  assert.equal(result.exitCode, 1);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.index, 0);
});

test('end to end: a ledger that is not valid JSON → hash_mismatch at index 0', async (t) => {
  const { dir, file } = await makeChain(t, 2);
  await writeFile(file, 'this is not json');
  const { print } = printer();
  const result = await verifyLog({ dir, key: KEY, print });
  assert.equal(result.exitCode, 1);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.index, 0);
  assert.equal(await readFile(file, 'utf8'), 'this is not json');
});

// ---------------------------------------------------------------------------
// verifyLog: the readable log against the chain, end to end (openAuditChain + createNightLog)
// ---------------------------------------------------------------------------

const validLine = (file, n) => `audit chain valid: ${n} entries (${file})`;

async function verifyNight({ dir, logFile }) {
  const { lines, print } = printer();
  const result = await verifyLog({ dir, key: KEY, logFile, print });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'plain JSON');
  return { result, lines };
}

function assertLogInvalid(result, logFile, lines, firstMismatch) {
  assert.equal(result.exitCode, 1);
  assert.equal(result.ok, false);
  assert.equal(result.firstBreak, null);
  assert.equal(result.error, null);
  assert.deepEqual(result.log, { file: logFile, lines, ok: false, firstMismatch });
}

test('end to end: an untouched night log matches its chain → exit 0, two lines, nothing written', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const before = await snapshot(dir);
  const logBefore = await readFile(logFile);
  const { result, lines } = await verifyNight({ dir, logFile });
  assert.deepEqual(result, {
    exitCode: 0,
    ok: true,
    length: 3,
    firstBreak: null,
    log: { file: logFile, lines: 3, ok: true, firstMismatch: null },
    error: null,
  });
  assert.deepEqual(lines, [validLine(file, 3), `log matches the chain: 3 lines (${logFile})`]);
  assert.deepEqual(await snapshot(dir), before);
  assert.ok((await readFile(logFile)).equals(logBefore), 'the log is not written');
});

test('end to end: one edited line → exit 1, line_mismatch naming that line', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  lines[1] = lines[1].replace('still_broken', 'already_fixed');
  await writeLogLines(logFile, lines);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assert.equal(result.length, 3);
  assertLogInvalid(result, logFile, 3, { line: 2, reason: 'line_mismatch' });
  assert.deepEqual(printed, [validLine(file, 3), `log INVALID: line 2 does not match chain entry 1 (line_mismatch) (${logFile})`]);
});

test('end to end: the first edited line wins when two are edited', async (t) => {
  const { dir, logFile } = await makeNight(t, 4);
  const lines = await readLogLines(logFile);
  lines[2] = `${lines[2]}x`;
  lines[3] = `${lines[3]}y`;
  await writeLogLines(logFile, lines);
  const { result } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 4, { line: 3, reason: 'line_mismatch' });
});

test('end to end: an edited first line is line 1, chain entry 0', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 2);
  const lines = await readLogLines(logFile);
  lines[0] = lines[0].replace('$0.0000', '$9.0000');
  await writeLogLines(logFile, lines);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 2, { line: 1, reason: 'line_mismatch' });
  assert.deepEqual(printed, [validLine(file, 2), `log INVALID: line 1 does not match chain entry 0 (line_mismatch) (${logFile})`]);
});

test('end to end: an added line at the end → exit 1, extra_line', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  lines.push('2026-12-19T01:00:09Z  #999  judge  already_fixed fixed_by_version  $0.0000');
  await writeLogLines(logFile, lines);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 4, { line: 4, reason: 'extra_line' });
  assert.deepEqual(printed, [validLine(file, 3), `log INVALID: 4 lines, 3 entries; line 4 has no entry (extra_line) (${logFile})`]);
});

test('end to end: a copy of the last line appended is still an extra line', async (t) => {
  const { dir, logFile } = await makeNight(t, 2);
  const lines = await readLogLines(logFile);
  lines.push(lines[1]);
  await writeLogLines(logFile, lines);
  const { result } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 3, { line: 3, reason: 'extra_line' });
});

test('end to end: an extra blank line at the end counts as a line → extra_line', async (t) => {
  const { dir, logFile } = await makeNight(t, 2);
  await writeFile(logFile, `${await readFile(logFile, 'utf8')}\n`);
  const { result } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 3, { line: 3, reason: 'extra_line' });
});

test('end to end: the last line deleted → exit 1, missing_line', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  lines.pop();
  await writeLogLines(logFile, lines);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 2, { line: 3, reason: 'missing_line' });
  assert.deepEqual(printed, [validLine(file, 3), `log INVALID: 2 lines, 3 entries; line 3 is missing (missing_line) (${logFile})`]);
});

test('end to end: an emptied log → missing_line at line 1', async (t) => {
  const { dir, logFile } = await makeNight(t, 2);
  await writeFile(logFile, '');
  const { result } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 0, { line: 1, reason: 'missing_line' });
});

test('end to end: a middle line deleted → the shifted line no longer matches (line_mismatch comes first)', async (t) => {
  const { dir, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  lines.splice(1, 1);
  await writeLogLines(logFile, lines);
  const { result } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 2, { line: 2, reason: 'line_mismatch' });
});

test('end to end: two lines swapped → line_mismatch at the first of them', async (t) => {
  const { dir, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  [lines[0], lines[1]] = [lines[1], lines[0]];
  await writeLogLines(logFile, lines);
  const { result } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 3, { line: 1, reason: 'line_mismatch' });
});

// Changed for the CRLF contract (log_chain's logLines drops ONE trailing '\r' per line): a single '\r' at the end of a
// line is no longer an edit (see the test below); a second trailing '\r' or a '\r' inside a line still is.
for (const [name, edit] of [
  ['two \\r at the end of a line', (l) => `${l}\r\r`],
  ['a \\r inside a line', (l) => `${l.slice(0, 10)}\r${l.slice(10)}`],
  ['a \\r at the start of a line', (l) => `\r${l}`],
  ['a trailing space', (l) => `${l} `],
  ['a leading space', (l) => ` ${l}`],
  ['a tab inside', (l) => l.replace('  ', '\t')],
]) {
  test(`end to end: ${name} counts as an edited line`, async (t) => {
    const { dir, logFile } = await makeNight(t, 3);
    const lines = await readLogLines(logFile);
    lines[2] = edit(lines[2]);
    await writeLogLines(logFile, lines);
    const { result } = await verifyNight({ dir, logFile });
    assertLogInvalid(result, logFile, 3, { line: 3, reason: 'line_mismatch' });
  });
}

test('end to end: one \\r at the end of a line (a CRLF ending on that line only) still matches → exit 0', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  lines[2] = `${lines[2]}\r`;
  await writeLogLines(logFile, lines);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.log, { file: logFile, lines: 3, ok: true, firstMismatch: null });
  assert.deepEqual(printed, [validLine(file, 3), `log matches the chain: 3 lines (${logFile})`]);
});

test('end to end: a CRLF copy of an untouched log matches its chain → exit 0, nothing written', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  await writeFile(logFile, `${lines.join('\r\n')}\r\n`);
  const before = await snapshot(dir);
  const logBefore = await readFile(logFile);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assert.deepEqual(result, {
    exitCode: 0,
    ok: true,
    length: 3,
    firstBreak: null,
    log: { file: logFile, lines: 3, ok: true, firstMismatch: null },
    error: null,
  });
  assert.deepEqual(printed, [validLine(file, 3), `log matches the chain: 3 lines (${logFile})`]);
  assert.deepEqual(await snapshot(dir), before);
  assert.ok((await readFile(logFile)).equals(logBefore), 'the CRLF log is not rewritten');
});

test('end to end: an edited line in a CRLF copy still fails → exit 1, line_mismatch naming that line', async (t) => {
  const { dir, file, logFile } = await makeNight(t, 3);
  const lines = await readLogLines(logFile);
  lines[1] = lines[1].replace('still_broken', 'already_fixed');
  await writeFile(logFile, `${lines.join('\r\n')}\r\n`);
  const { result, lines: printed } = await verifyNight({ dir, logFile });
  assertLogInvalid(result, logFile, 3, { line: 2, reason: 'line_mismatch' });
  assert.deepEqual(printed, [validLine(file, 3), `log INVALID: line 2 does not match chain entry 1 (line_mismatch) (${logFile})`]);
});

for (const [name, edit] of [
  ['a second \\r', (l) => `${l}\r`],
  ['a trailing space', (l) => `${l} `],
  ['a \\r inside the line', (l) => `${l.slice(0, 10)}\r${l.slice(10)}`],
]) {
  test(`end to end: ${name} in a CRLF copy still counts as an edited line`, async (t) => {
    const { dir, logFile } = await makeNight(t, 3);
    const lines = await readLogLines(logFile);
    lines[2] = edit(lines[2]);
    await writeFile(logFile, `${lines.join('\r\n')}\r\n`);
    const { result } = await verifyNight({ dir, logFile });
    assertLogInvalid(result, logFile, 3, { line: 3, reason: 'line_mismatch' });
  });
}

test('end to end: a CRLF copy with an added line → extra_line; with the last line cut → missing_line', async (t) => {
  const { dir, logFile } = await makeNight(t, 2);
  const lines = await readLogLines(logFile);
  await writeFile(logFile, `${[...lines, lines[1]].join('\r\n')}\r\n`);
  assertLogInvalid((await verifyNight({ dir, logFile })).result, logFile, 3, { line: 3, reason: 'extra_line' });
  await writeFile(logFile, `${lines[0]}\r\n`);
  assertLogInvalid((await verifyNight({ dir, logFile })).result, logFile, 1, { line: 2, reason: 'missing_line' });
});

test('end to end: the log is checked only when the chain is valid (log null, no log line)', async (t) => {
  const { dir, file, logFile, written } = await makeNight(t, 3);
  const ledger = await readLedger(file);
  ledger.entries[1].authorization.action = 'tampered';
  await writeLedger(file, ledger);
  await writeFile(logFile, 'not the log at all\n');
  const { result, lines } = await verifyNight({ dir, logFile });
  assert.equal(result.exitCode, 1);
  assert.equal(result.ok, false);
  assert.equal(result.log, null);
  assert.equal(result.firstBreak.reason, 'hash_mismatch');
  assert.equal(result.firstBreak.index, 1);
  assert.equal(result.firstBreak.entryId, written[1].audit.entryId);
  const b = result.firstBreak;
  assert.deepEqual(lines, [`audit chain INVALID: 3 entries; first break at index ${b.index} (${b.entryId}): ${b.reason}: ${b.message}`]);
});

// ---------------------------------------------------------------------------
// the entry point: `node src/cli/verify_log.js <nightId>` from the project root
// ---------------------------------------------------------------------------

const VERIFY_LOG_CLI = fileURLToPath(new URL('../../src/cli/verify_log.js', import.meta.url));

/** Runs the CLI with an argument array (never a shell) in `cwd`; resolves with its exit code and output. */
function runCli(cwd, args, extraEnv = {}) {
  const env = { AUDIT_LOG_KEY: KEY, ...extraEnv };
  for (const name of ['SystemRoot', 'PATH', 'Path', 'TEMP', 'TMP']) if (process.env[name] !== undefined) env[name] = process.env[name];
  return new Promise((resolve) => {
    execFile(process.execPath, [VERIFY_LOG_CLI, ...args], { cwd, env, windowsHide: true, timeout: 60_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

test('the CLI maps <nightId> to <cwd>/runs/audit/<nightId> and <cwd>/runs/<nightId>.log: exit 0, then 1 after one log line is edited', async (t) => {
  const { root, logFile } = await makeNight(t, 3);
  assert.ok(root.includes(' '), 'the temp root has a space in its name');
  const before = await runCli(root, [NIGHT]);
  assert.equal(before.code, 0, `stdout: ${before.stdout}\nstderr: ${before.stderr}`);
  assert.match(before.stdout, /audit chain valid: 3 entries/);
  assert.match(before.stdout, /log matches the chain: 3 lines/);

  const lines = await readLogLines(logFile);
  lines[1] = lines[1].replace('still_broken', 'already_fixed');
  await writeLogLines(logFile, lines);
  const after = await runCli(root, [NIGHT]);
  assert.equal(after.code, 1, `stdout: ${after.stdout}\nstderr: ${after.stderr}`);
  assert.match(after.stdout, /log INVALID: line 2 does not match chain entry 1 \(line_mismatch\)/);
});

test('the CLI with another nightId does not read this night (exit 2: no ledger there)', async (t) => {
  const { root } = await makeNight(t, 1);
  const other = await runCli(root, ['night-1999-01-01']);
  assert.equal(other.code, 2, `stdout: ${other.stdout}\nstderr: ${other.stderr}`);
});

test('end to end: a restarted night (the chain reopened, more lines) still matches', async (t) => {
  const { root, dir, file, logFile } = await makeNight(t, 2);
  const now = ticking(T0 + 60_000);
  const chain = await openAuditChain({ dir, key: KEY, now });
  const log = createNightLog({ runsDir: path.join(root, 'runs'), nightId: NIGHT, chain, now });
  await log.write({ issue: null, step: 'night_start', result: 'resumed' });
  await chain.close();
  const { result, lines } = await verifyNight({ dir, logFile });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.log, { file: logFile, lines: 3, ok: true, firstMismatch: null });
  assert.deepEqual(lines, [validLine(file, 3), `log matches the chain: 3 lines (${logFile})`]);
});
