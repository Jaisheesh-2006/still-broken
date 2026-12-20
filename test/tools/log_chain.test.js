// Black-box tests of src/tools/log_chain.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { logLines, chainFingerprints, compareLog, parseLogLine, planLogRecovery, sha256 as chainSha256 } from '../../src/tools/log_chain.js';
import { formatLogLine } from '../../src/tools/log.js';
import { openAuditChain } from '../../src/tools/audit_chain.js';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

test('sha256: the contract example, lower-case hex of the UTF-8 text', () => {
  assert.equal(chainSha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(chainSha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // UTF-8: 'é' is two bytes (c3 a9)
  assert.equal(chainSha256('é'), createHash('sha256').update(Buffer.from([0xc3, 0xa9])).digest('hex'));
  assert.match(chainSha256('2026-12-20T01:02:03Z  #929  judge  still_broken  $0.0000'), /^[0-9a-f]{64}$/);
  assert.notEqual(chainSha256('a'), chainSha256('a\n'));
  assert.equal(chainSha256('night line'), sha256('night line'));
});
const T0 = Date.UTC(2026, 11, 20, 1, 2, 3);
const KEY = 'log-chain-test-key-0123456789';

/** Real night log lines, as formatLogLine writes them. */
const L1 = formatLogLine({ at: T0, issue: null, step: 'night_start', result: 'budget $5' });
const L2 = formatLogLine({ at: T0 + 1000, issue: 929, step: 'judge', result: 'still_broken fails_today [attempt 1]' });
const L3 = formatLogLine({ at: T0 + 2000, issue: 933, step: 'reproducer', result: 'written attempt 1', costUsd: 0.21 });

const lf = (...lines) => `${lines.join('\n')}\n`;
const crlf = (...lines) => `${lines.join('\r\n')}\r\n`;

// ---------------------------------------------------------------------------
// logLines
// ---------------------------------------------------------------------------

test('logLines: the contract examples', () => {
  assert.deepEqual(logLines('a\nb\n'), ['a', 'b']);
  assert.deepEqual(logLines('a\r\nb\r\n'), ['a', 'b']);
  assert.deepEqual(logLines('a\r\r\n'), ['a\r']);
});

test('logLines: the empty text has no lines', () => {
  assert.deepEqual(logLines(''), []);
});

test('logLines: a last line without its newline is still a line', () => {
  assert.deepEqual(logLines('a\nb'), ['a', 'b']);
  assert.deepEqual(logLines('a'), ['a']);
});

test('logLines: only the one empty piece after the final newline is dropped (a blank line counts)', () => {
  assert.deepEqual(logLines('a\n\n'), ['a', '']);
  assert.deepEqual(logLines('\n'), ['']);
  assert.deepEqual(logLines('\r\n'), ['']);
  assert.deepEqual(logLines('a\n\nb\n'), ['a', '', 'b']);
});

test('logLines: mixed LF and CRLF lines read the same', () => {
  assert.deepEqual(logLines('a\r\nb\nc\r\n'), ['a', 'b', 'c']);
});

test('logLines: one trailing \\r is dropped even on a last line without a newline', () => {
  assert.deepEqual(logLines('a\nb\r'), ['a', 'b']);
});

test('logLines: nothing else is trimmed (a second \\r, a \\r inside, spaces, tabs)', () => {
  assert.deepEqual(logLines('a\r\r\nb\n'), ['a\r', 'b']);
  assert.deepEqual(logLines('a\rb\n'), ['a\rb']);
  assert.deepEqual(logLines('\ra\n'), ['\ra']);
  assert.deepEqual(logLines('a \n'), ['a ']);
  assert.deepEqual(logLines(' a\r\n'), [' a']);
  assert.deepEqual(logLines('a \r\n'), ['a ']);
  assert.deepEqual(logLines('a\t\n'), ['a\t']);
});

test('logLines: a real night log and its CRLF copy give the same lines', () => {
  assert.deepEqual(logLines(lf(L1, L2, L3)), [L1, L2, L3]);
  assert.deepEqual(logLines(crlf(L1, L2, L3)), [L1, L2, L3]);
});

for (const bad of [undefined, null, 5, ['a'], Buffer.from('a\n'), { length: 0 }]) {
  test(`logLines throws TypeError for ${Buffer.isBuffer(bad) ? 'a Buffer' : JSON.stringify(bad)}`, () => {
    assert.throws(() => logLines(bad), TypeError);
  });
}

// ---------------------------------------------------------------------------
// chainFingerprints
// ---------------------------------------------------------------------------

test('chainFingerprints: the contract example', () => {
  assert.deepEqual(chainFingerprints('{"version":1,"entries":[{"authorization":{"fingerprint":"ab"}}]}'), ['ab']);
});

test('chainFingerprints: entries in file order; a bare array works too', () => {
  const entries = [
    { authorization: { fingerprint: 'f0' } },
    { authorization: { fingerprint: 'f1' } },
    { authorization: { fingerprint: 'f2' } },
  ];
  assert.deepEqual(chainFingerprints(JSON.stringify({ version: 1, entries })), ['f0', 'f1', 'f2']);
  assert.deepEqual(chainFingerprints(JSON.stringify(entries)), ['f0', 'f1', 'f2']);
  assert.deepEqual(chainFingerprints(JSON.stringify(entries, null, 2)), ['f0', 'f1', 'f2']);
});

test('chainFingerprints: an entry without a fingerprint gives null', () => {
  const text = JSON.stringify({
    version: 1,
    entries: [{ authorization: { fingerprint: 'f0' } }, { authorization: {} }, {}, { authorization: { fingerprint: 'f3' } }],
  });
  assert.deepEqual(chainFingerprints(text), ['f0', null, null, 'f3']);
});

test('chainFingerprints: a JSON value with no entries array gives []', () => {
  for (const text of ['{}', '{"version":1}', '{"version":1,"entries":5}', '{"entries":"x"}', 'null', '5', '"text"', 'true']) {
    assert.deepEqual(chainFingerprints(text), [], text);
  }
  assert.deepEqual(chainFingerprints('{"version":1,"entries":[]}'), []);
  assert.deepEqual(chainFingerprints('[]'), []);
});

test('chainFingerprints: text that is not JSON is a SyntaxError', () => {
  for (const text of ['', 'not json', '{"version":1,"entries":[', '{entries:[]}']) {
    assert.throws(() => chainFingerprints(text), SyntaxError, text);
  }
});

test('chainFingerprints: a real chain written by openAuditChain gives sha256 of each line, in order', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken log chain '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'audit dir');
  let ms = T0;
  const chain = await openAuditChain({ dir, key: KEY, now: () => (ms += 1000) });
  const lines = [L1, L2, L3];
  await chain.append({ line: L1, issue: null, step: 'night_start' });
  await chain.append({ line: L2, issue: 929, step: 'judge' });
  await chain.append({ line: L3, issue: 933, step: 'reproducer' });
  await chain.close();
  const text = await readFile(chain.file, 'utf8');
  assert.deepEqual(chainFingerprints(text), lines.map(sha256));
  assert.equal(compareLog(logLines(lf(...lines)), chainFingerprints(text)), null);
});

// ---------------------------------------------------------------------------
// compareLog
// ---------------------------------------------------------------------------

test('compareLog: the contract examples', () => {
  assert.equal(compareLog(['a'], [sha256('a')]), null);
  assert.deepEqual(compareLog(['a', 'b'], [sha256('a')]), { line: 2, reason: 'extra_line' });
});

test('compareLog: nothing against nothing matches', () => {
  assert.equal(compareLog([], []), null);
});

test('compareLog: every line matching its fingerprint, equal counts → null', () => {
  assert.equal(compareLog([L1, L2, L3], [L1, L2, L3].map(sha256)), null);
});

test('compareLog: a changed line → line_mismatch at that line (1-based)', () => {
  const fps = [L1, L2, L3].map(sha256);
  assert.deepEqual(compareLog([`${L1}x`, L2, L3], fps), { line: 1, reason: 'line_mismatch' });
  assert.deepEqual(compareLog([L1, L2, `${L3} `], fps), { line: 3, reason: 'line_mismatch' });
  assert.deepEqual(compareLog([L1, `${L2}\r`, L3], fps), { line: 2, reason: 'line_mismatch' });
});

test('compareLog: the first mismatch wins', () => {
  assert.deepEqual(compareLog(['a', 'X', 'Y'], ['a', 'b', 'c'].map(sha256)), { line: 2, reason: 'line_mismatch' });
});

test('compareLog: extra lines → extra_line at entries + 1', () => {
  assert.deepEqual(compareLog(['a', 'b', 'c'], [sha256('a')]), { line: 2, reason: 'extra_line' });
  assert.deepEqual(compareLog(['a'], []), { line: 1, reason: 'extra_line' });
});

test('compareLog: missing lines → missing_line at lines + 1', () => {
  assert.deepEqual(compareLog(['a'], ['a', 'b', 'c'].map(sha256)), { line: 2, reason: 'missing_line' });
  assert.deepEqual(compareLog([], [sha256('a')]), { line: 1, reason: 'missing_line' });
});

test('compareLog: a line_mismatch within the shorter count comes before extra_line or missing_line', () => {
  assert.deepEqual(compareLog(['a', 'X', 'c'], ['a', 'b'].map(sha256)), { line: 2, reason: 'line_mismatch' });
  assert.deepEqual(compareLog(['X'], ['a', 'b'].map(sha256)), { line: 1, reason: 'line_mismatch' });
});

test('compareLog: a null fingerprint matches no line', () => {
  assert.deepEqual(compareLog(['a', 'b'], [sha256('a'), null]), { line: 2, reason: 'line_mismatch' });
});

test('compareLog: a hash of the line with its newline is not the line\'s fingerprint', () => {
  assert.deepEqual(compareLog(['a'], [sha256('a\n')]), { line: 1, reason: 'line_mismatch' });
});

for (const [name, lines, fps] of [
  ['lines not an array', 'a\n', []],
  ['lines null', null, []],
  ['fingerprints not an array', ['a'], 'ab'],
  ['fingerprints undefined', ['a'], undefined],
]) {
  test(`compareLog throws TypeError: ${name}`, () => {
    assert.throws(() => compareLog(lines, fps), TypeError);
  });
}

// ---------------------------------------------------------------------------
// parseLogLine
// ---------------------------------------------------------------------------

test('parseLogLine: the contract examples', () => {
  assert.deepEqual(parseLogLine('2026-12-20T01:02:03Z  #929  judge  still_broken  $0.0000'), { issue: 929, step: 'judge' });
  assert.deepEqual(parseLogLine('1970-01-01T00:00:00Z  -  night_start    $0.0000'), { issue: null, step: 'night_start' });
  assert.equal(parseLogLine('hand-written text'), null);
});

test('parseLogLine reads back every line formatLogLine writes', () => {
  for (const entry of [
    { at: T0, issue: 929, step: 'run_repro', result: 'failed_assertion' },
    { at: 0, issue: null, step: 'night_start', result: 'budget $5\nretries 2' },
    { at: 0, issue: 7, step: 'tirion', result: 'ok', costUsd: 0.12345 },
    { at: T0, issue: 1200, step: 'reproducer', result: 'written attempt 2 [attempt 1, pass 2/2]', costUsd: 1.25 },
    { at: T0, issue: null, step: 'log_check', result: 'log and chain differ: 3 lines, 1 entries' },
    { at: T0, issue: 933, step: 'judge', result: 'a  b  with  double  spaces' },
    { at: T0, issue: null, step: 'night_stop', result: '' },
  ]) {
    const line = formatLogLine(entry);
    assert.deepEqual(parseLogLine(line), { issue: entry.issue, step: entry.step }, line);
  }
});

test('parseLogLine: lines not in the format give null', () => {
  for (const line of [
    '',
    'hand-written text',
    'not the log at all',
    '2026-12-20T01:02:03Z  #929  judge  still_broken',
    '2026-12-20T01:02:03Z',
  ]) {
    assert.equal(parseLogLine(line), null, JSON.stringify(line));
  }
});

// ---------------------------------------------------------------------------
// planLogRecovery
// ---------------------------------------------------------------------------

test('planLogRecovery: log and chain match → none', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1, L2), fingerprints: [L1, L2].map(sha256) }), { action: 'none', lines: 2, entries: 2 });
});

test('planLogRecovery: an empty log and an empty chain → none, 0 lines, 0 entries', () => {
  assert.deepEqual(planLogRecovery({ logText: '', fingerprints: [] }), { action: 'none', lines: 0, entries: 0 });
});

test('planLogRecovery: a CRLF copy of a matching log → none', () => {
  assert.deepEqual(planLogRecovery({ logText: crlf(L1, L2, L3), fingerprints: [L1, L2, L3].map(sha256) }), { action: 'none', lines: 3, entries: 3 });
});

test('planLogRecovery: one unchained last line that parses → recover it, with its issue and step', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1, L2), fingerprints: [sha256(L1)] }), {
    action: 'recover', lines: 2, entries: 1, line: L2, issue: 929, step: 'judge',
  });
});

test('planLogRecovery: a night-level last line recovers with issue null', () => {
  const last = formatLogLine({ at: T0 + 5000, issue: null, step: 'night_stop', result: 'night x stopped (done)' });
  assert.deepEqual(planLogRecovery({ logText: lf(L2, last), fingerprints: [sha256(L2)] }), {
    action: 'recover', lines: 2, entries: 1, line: last, issue: null, step: 'night_stop',
  });
});

test('planLogRecovery: the only line of a log with no chain yet → recover', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L3), fingerprints: [] }), {
    action: 'recover', lines: 1, entries: 0, line: L3, issue: 933, step: 'reproducer',
  });
});

test('planLogRecovery: a CRLF log recovers the line without its \\r', () => {
  const plan = planLogRecovery({ logText: crlf(L1, L2, L3), fingerprints: [L1, L2].map(sha256) });
  assert.deepEqual(plan, { action: 'recover', lines: 3, entries: 2, line: L3, issue: 933, step: 'reproducer' });
  assert.ok(!plan.line.includes('\r'));
});

test('planLogRecovery: the recovered line is the one whose sha256 the chain will hold', () => {
  const plan = planLogRecovery({ logText: lf(L1, L2, L3), fingerprints: [L1, L2].map(sha256) });
  assert.equal(plan.action, 'recover');
  assert.equal(compareLog(logLines(lf(L1, L2, L3)), [L1, L2, plan.line].map(sha256)), null);
});

test('planLogRecovery: a last line that does not parse → differ', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1, 'hand-written text'), fingerprints: [sha256(L1)] }), { action: 'differ', lines: 2, entries: 1 });
  assert.deepEqual(planLogRecovery({ logText: lf(L1, ''), fingerprints: [sha256(L1)] }), { action: 'differ', lines: 2, entries: 1 });
});

test('planLogRecovery: an extra last line but an earlier line mismatched → differ', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(`${L1}x`, L2), fingerprints: [sha256(L1)] }), { action: 'differ', lines: 2, entries: 1 });
  assert.deepEqual(planLogRecovery({ logText: lf(L1, `${L2} `, L3), fingerprints: [L1, L2].map(sha256) }), { action: 'differ', lines: 3, entries: 2 });
});

test('planLogRecovery: two unchained lines → differ (the contract example)', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1, L2, L3), fingerprints: [sha256(L1)] }), { action: 'differ', lines: 3, entries: 1 });
  assert.deepEqual(planLogRecovery({ logText: lf(L2, L3), fingerprints: [] }), { action: 'differ', lines: 2, entries: 0 });
});

test('planLogRecovery: missing lines → differ', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1), fingerprints: [L1, L2].map(sha256) }), { action: 'differ', lines: 1, entries: 2 });
  assert.deepEqual(planLogRecovery({ logText: '', fingerprints: [sha256(L1)] }), { action: 'differ', lines: 0, entries: 1 });
});

test('planLogRecovery: equal counts with an edited line → differ', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1, `${L2}x`), fingerprints: [L1, L2].map(sha256) }), { action: 'differ', lines: 2, entries: 2 });
  assert.deepEqual(planLogRecovery({ logText: lf(` ${L1}`, L2), fingerprints: [L1, L2].map(sha256) }), { action: 'differ', lines: 2, entries: 2 });
  // One '\r' before the '\n' is a CRLF ending, not an edit.
  assert.deepEqual(planLogRecovery({ logText: lf(L1, `${L2}\r`), fingerprints: [L1, L2].map(sha256) }), { action: 'none', lines: 2, entries: 2 });
});

test('planLogRecovery: a second trailing \\r still counts as an edit in a CRLF log', () => {
  assert.deepEqual(planLogRecovery({ logText: `${L1}\r\n${L2}\r\r\n`, fingerprints: [L1, L2].map(sha256) }), { action: 'differ', lines: 2, entries: 2 });
});

test('planLogRecovery: a null fingerprint in the chain → differ', () => {
  assert.deepEqual(planLogRecovery({ logText: lf(L1, L2), fingerprints: [null, sha256(L2)] }), { action: 'differ', lines: 2, entries: 2 });
});

test('planLogRecovery: results are plain JSON', () => {
  for (const input of [
    { logText: lf(L1), fingerprints: [sha256(L1)] },
    { logText: lf(L1, L2), fingerprints: [sha256(L1)] },
    { logText: lf(L1, L2, L3), fingerprints: [sha256(L1)] },
  ]) {
    const plan = planLogRecovery(input);
    assert.deepEqual(JSON.parse(JSON.stringify(plan)), plan);
  }
});

for (const [name, input] of [
  ['logText not a string', { logText: null, fingerprints: [] }],
  ['logText a Buffer', { logText: Buffer.from('a\n'), fingerprints: [] }],
  ['fingerprints not an array', { logText: '', fingerprints: null }],
  ['fingerprints a string', { logText: 'a\n', fingerprints: 'ab' }],
]) {
  test(`planLogRecovery throws TypeError: ${name}`, () => {
    assert.throws(() => planLogRecovery(input), TypeError);
  });
}
