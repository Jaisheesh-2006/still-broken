import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { formatLogLine, appendLog, NIGHT_ID_PATTERN, MAX_NIGHT_ID_LENGTH, isNightId } from '../../src/tools/log.js';

async function makeTempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'still broken log-'));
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

const base = { at: 0, issue: 1, step: 'run_repro', result: 'ok' };

// ---------- formatLogLine ----------

test('formatLogLine: example with an issue number and milliseconds dropped', () => {
  const line = formatLogLine({
    at: Date.UTC(2026, 11, 19, 10, 42, 7, 450),
    issue: 929,
    step: 'run_repro',
    result: 'failed_assertion',
    costUsd: 0,
  });
  assert.equal(line, '2026-12-19T10:42:07Z  #929  run_repro  failed_assertion  $0.0000');
});

test('formatLogLine: example with a null issue and a newline in the result', () => {
  const line = formatLogLine({ at: 0, issue: null, step: 'night_start', result: 'budget $5\nretries 2' });
  assert.equal(line, '1970-01-01T00:00:00Z  -  night_start  budget $5 retries 2  $0.0000');
});

test('formatLogLine: example with cost rounded to four decimals', () => {
  const line = formatLogLine({ at: 0, issue: 7, step: 'tirion', result: 'ok', costUsd: 0.12345 });
  assert.equal(line, '1970-01-01T00:00:00Z  #7  tirion  ok  $0.1235');
});

test('formatLogLine: costUsd defaults to 0', () => {
  assert.ok(formatLogLine(base).endsWith('  $0.0000'));
});

test('formatLogLine: cost always has four decimals', () => {
  assert.ok(formatLogLine({ ...base, costUsd: 12.5 }).endsWith('  $12.5000'));
  assert.ok(formatLogLine({ ...base, costUsd: 3 }).endsWith('  $3.0000'));
  assert.ok(formatLogLine({ ...base, costUsd: 0.00004 }).endsWith('  $0.0000'));
  assert.ok(formatLogLine({ ...base, costUsd: 0.00006 }).endsWith('  $0.0001'));
});

test('formatLogLine: milliseconds are dropped, not rounded up', () => {
  const line = formatLogLine({ ...base, at: Date.UTC(2026, 11, 19, 10, 42, 7, 999) });
  assert.ok(line.startsWith('2026-12-19T10:42:07Z  '));
});

test('formatLogLine: time is UTC and ends with Z', () => {
  const line = formatLogLine({ ...base, at: Date.UTC(2024, 1, 29, 23, 59, 59, 0) });
  assert.ok(line.startsWith('2024-02-29T23:59:59Z  '));
});

test('formatLogLine: the time before 1970 still formats as UTC ISO to the second', () => {
  const line = formatLogLine({ ...base, at: -1000 });
  assert.ok(line.startsWith('1969-12-31T23:59:59Z  '));
});

test('formatLogLine: issue is shown as #<n>', () => {
  assert.equal(formatLogLine({ ...base, issue: 1 }).split('  ')[1], '#1');
  assert.equal(formatLogLine({ ...base, issue: 123456 }).split('  ')[1], '#123456');
});

test('formatLogLine: a null issue is shown as a dash', () => {
  assert.equal(formatLogLine({ ...base, issue: null }).split('  ')[1], '-');
});

test('formatLogLine: fields are joined by two spaces with no trailing newline', () => {
  const line = formatLogLine({ at: 0, issue: 5, step: 'step_x', result: 'done', costUsd: 1 });
  assert.deepEqual(line.split('  '), ['1970-01-01T00:00:00Z', '#5', 'step_x', 'done', '$1.0000']);
  assert.ok(!line.endsWith('\n'));
  assert.ok(!line.includes('\n'));
});

test('formatLogLine: runs of CR, LF and tab in the result each become one space', () => {
  const resultOf = (result) => formatLogLine({ ...base, result }).split('  ')[3];
  assert.equal(resultOf('a\nb'), 'a b');
  assert.equal(resultOf('a\rb'), 'a b');
  assert.equal(resultOf('a\tb'), 'a b');
  assert.equal(resultOf('a\r\nb'), 'a b');
  assert.equal(resultOf('a\n\n\n\nb'), 'a b');
  assert.equal(resultOf('a\r\n\t\r\nb'), 'a b');
  assert.equal(resultOf('a\nb\tc\r\nd'), 'a b c d');
});

test('formatLogLine: the result is trimmed after the replacement', () => {
  const resultOf = (result) => formatLogLine({ ...base, result }).split('  ')[3];
  assert.equal(resultOf('  padded  '), 'padded');
  assert.equal(resultOf('\n\nlead'), 'lead');
  assert.equal(resultOf('trail\r\n'), 'trail');
  assert.equal(resultOf('\t x \t'), 'x');
});

test('formatLogLine: the result never leaves a CR, LF or tab in the line', () => {
  const line = formatLogLine({ ...base, result: '\r\n\tfirst\r\nsecond\t\tthird\n' });
  assert.ok(!/[\r\n\t]/.test(line));
  assert.ok(line.includes('first second third'));
});

test('formatLogLine: plain spaces inside the result are kept', () => {
  const line = formatLogLine({ ...base, result: 'keep  these   spaces' });
  assert.ok(line.endsWith('keep  these   spaces  $0.0000'));
});

test('formatLogLine: dollar signs and unicode in the result are kept', () => {
  const line = formatLogLine({ ...base, result: 'cost $5 — ok ✓' });
  assert.ok(line.includes('cost $5 — ok ✓'));
});

test('formatLogLine: an empty result is allowed because it is still a string', () => {
  assert.equal(formatLogLine({ ...base, result: '' }), '1970-01-01T00:00:00Z  #1  run_repro    $0.0000');
});

test('formatLogLine: is pure, so the same input gives the same line and the input is unchanged', () => {
  const entry = { at: 5000, issue: 3, step: 's', result: 'a\nb', costUsd: 0.5 };
  const copy = { ...entry };
  assert.equal(formatLogLine(entry), formatLogLine(entry));
  assert.deepEqual(entry, copy);
});

test('formatLogLine: rejects an at that is not a finite number', () => {
  for (const at of [NaN, Infinity, -Infinity, '0', null, undefined, {}]) {
    assert.throws(() => formatLogLine({ ...base, at }), TypeError, `at=${String(at)}`);
  }
});

test('formatLogLine: rejects an issue that is neither null nor a positive integer', () => {
  for (const issue of [0, -1, 1.5, NaN, Infinity, '5', '#5', undefined, {}, true]) {
    assert.throws(() => formatLogLine({ ...base, issue }), TypeError, `issue=${String(issue)}`);
  }
});

test('formatLogLine: rejects a step that is empty, not a string, or has whitespace', () => {
  for (const step of ['', 'two words', 'tab\tbed', 'new\nline', ' lead', 'trail ', 5, null, undefined, {}]) {
    assert.throws(() => formatLogLine({ ...base, step }), TypeError, `step=${JSON.stringify(step)}`);
  }
});

test('formatLogLine: rejects a result that is not a string', () => {
  for (const result of [5, null, undefined, {}, ['a'], true]) {
    assert.throws(() => formatLogLine({ ...base, result }), TypeError, `result=${String(result)}`);
  }
});

test('formatLogLine: rejects a costUsd that is negative, NaN or not finite', () => {
  for (const costUsd of [-1, -0.0001, NaN, Infinity, -Infinity]) {
    assert.throws(() => formatLogLine({ ...base, costUsd }), TypeError, `costUsd=${String(costUsd)}`);
  }
});

// ---------- appendLog ----------

test('appendLog: example writes the file and returns file and line', async (t) => {
  const runsDir = path.join(await makeTempDir(t), 'runs');
  const out = await appendLog({
    runsDir,
    nightId: 'night-2026-12-19',
    issue: 929,
    step: 'run_repro',
    result: 'passed',
    now: () => 0,
  });
  assert.deepEqual(out, {
    file: path.join(runsDir, 'night-2026-12-19.log'),
    line: '1970-01-01T00:00:00Z  #929  run_repro  passed  $0.0000',
  });
  const text = await fs.readFile(out.file, 'utf8');
  assert.equal(text, '1970-01-01T00:00:00Z  #929  run_repro  passed  $0.0000\n');
});

test('appendLog: a second call appends, leaving exactly two newline-terminated lines', async (t) => {
  const runsDir = path.join(await makeTempDir(t), 'runs');
  const first = await appendLog({ runsDir, nightId: 'n1', issue: 929, step: 'run_repro', result: 'passed', now: () => 0 });
  const second = await appendLog({
    runsDir,
    nightId: 'n1',
    issue: null,
    step: 'night_end',
    result: 'done',
    costUsd: 1.5,
    now: () => 2000,
  });
  const text = await fs.readFile(first.file, 'utf8');
  assert.equal(second.file, first.file);
  assert.equal(text, `${first.line}\n${second.line}\n`);
  assert.equal(text.split('\n').length, 3);
  assert.equal(second.line, '1970-01-01T00:00:02Z  -  night_end  done  $1.5000');
});

test('appendLog: the returned line equals formatLogLine with at taken from now()', async (t) => {
  const runsDir = await makeTempDir(t);
  const at = Date.UTC(2026, 11, 19, 1, 2, 3, 999);
  const out = await appendLog({
    runsDir,
    nightId: 'night',
    issue: 12,
    step: 'tirion',
    result: 'multi\nline\tresult',
    costUsd: 0.12345,
    now: () => at,
  });
  const expected = formatLogLine({ at, issue: 12, step: 'tirion', result: 'multi\nline\tresult', costUsd: 0.12345 });
  assert.equal(out.line, expected);
  assert.ok(!out.line.endsWith('\n'));
  assert.equal(await fs.readFile(out.file, 'utf8'), `${expected}\n`);
});

test('appendLog: a result with newlines still produces exactly one line in the file', async (t) => {
  const runsDir = await makeTempDir(t);
  const out = await appendLog({ runsDir, nightId: 'n', issue: 1, step: 's', result: 'a\r\nb\n\nc', now: () => 0 });
  const text = await fs.readFile(out.file, 'utf8');
  assert.equal(text.split('\n').length, 2);
  assert.ok(text.endsWith('\n'));
});

test('appendLog: now defaults to Date.now', async (t) => {
  const runsDir = await makeTempDir(t);
  const before = Math.floor(Date.now() / 1000) * 1000;
  const out = await appendLog({ runsDir, nightId: 'night', issue: 1, step: 's', result: 'r' });
  const after = Date.now();
  const stamp = Date.parse(out.line.split('  ')[0]);
  assert.ok(stamp >= before && stamp <= after, `timestamp ${out.line.split('  ')[0]} not between before and after`);
});

test('appendLog: costUsd defaults to 0', async (t) => {
  const runsDir = await makeTempDir(t);
  const out = await appendLog({ runsDir, nightId: 'night', issue: 1, step: 's', result: 'r', now: () => 0 });
  assert.ok(out.line.endsWith('  $0.0000'));
});

test('appendLog: creates runsDir recursively when it is missing, including paths with spaces', async (t) => {
  const runsDir = path.join(await makeTempDir(t), 'deep folder', 'more spaces', 'runs');
  const out = await appendLog({ runsDir, nightId: 'night', issue: 1, step: 's', result: 'r', now: () => 0 });
  assert.equal(out.file, path.join(runsDir, 'night.log'));
  assert.ok((await fs.stat(out.file)).isFile());
});

test('appendLog: works when runsDir already exists', async (t) => {
  const runsDir = await makeTempDir(t);
  const out = await appendLog({ runsDir, nightId: 'night', issue: 1, step: 's', result: 'r', now: () => 0 });
  assert.deepEqual(await fs.readdir(runsDir), ['night.log']);
  assert.equal(path.dirname(out.file), runsDir);
});

test('appendLog: never rewrites or removes earlier lines of an existing file', async (t) => {
  const runsDir = await makeTempDir(t);
  const file = path.join(runsDir, 'night.log');
  await fs.writeFile(file, 'old line one\nold line two\n');
  const out = await appendLog({ runsDir, nightId: 'night', issue: 2, step: 's', result: 'new', now: () => 0 });
  assert.equal(await fs.readFile(file, 'utf8'), `old line one\nold line two\n${out.line}\n`);
});

test('appendLog: different nights go to different files', async (t) => {
  const runsDir = await makeTempDir(t);
  const a = await appendLog({ runsDir, nightId: 'night-a', issue: 1, step: 's', result: 'a', now: () => 0 });
  const b = await appendLog({ runsDir, nightId: 'night-b', issue: 1, step: 's', result: 'b', now: () => 0 });
  assert.notEqual(a.file, b.file);
  assert.deepEqual((await fs.readdir(runsDir)).sort(), ['night-a.log', 'night-b.log']);
  assert.equal(await fs.readFile(a.file, 'utf8'), `${a.line}\n`);
  assert.equal(await fs.readFile(b.file, 'utf8'), `${b.line}\n`);
});

test('appendLog: accepts nightIds that match the allowed pattern', async (t) => {
  const runsDir = await makeTempDir(t);
  for (const nightId of ['a', '0', 'night-2026-12-19', 'Night_1', 'a.b-c_d', 'x.log']) {
    const out = await appendLog({ runsDir, nightId, issue: 1, step: 's', result: 'r', now: () => 0 });
    assert.equal(out.file, path.join(runsDir, `${nightId}.log`));
  }
});

test('appendLog: many appends at once keep every line whole', async (t) => {
  const runsDir = await makeTempDir(t);
  const count = 25;
  await Promise.all(
    Array.from({ length: count }, (_, i) =>
      appendLog({ runsDir, nightId: 'night', issue: i + 1, step: 'step', result: `result ${i + 1}`, now: () => 0 }),
    ),
  );
  const lines = (await fs.readFile(path.join(runsDir, 'night.log'), 'utf8')).split('\n');
  assert.equal(lines.pop(), '');
  assert.equal(lines.length, count);
  const issues = lines.map((line) => Number(line.split('  ')[1].slice(1))).sort((a, b) => a - b);
  assert.deepEqual(
    issues,
    Array.from({ length: count }, (_, i) => i + 1),
  );
  for (const line of lines) assert.match(line, /^1970-01-01T00:00:00Z {2}#\d+ {2}step {2}result \d+ {2}\$0\.0000$/);
});

test('appendLog: rejects an invalid runsDir with a TypeError', async () => {
  for (const runsDir of ['', undefined, null, 5, {}, ['x']]) {
    await assert.rejects(
      appendLog({ runsDir, nightId: 'night', issue: 1, step: 's', result: 'r', now: () => 0 }),
      TypeError,
      `runsDir=${String(runsDir)}`,
    );
  }
});

test('appendLog: rejects an invalid nightId with a TypeError and writes nothing', async (t) => {
  const root = await makeTempDir(t);
  const runsDir = path.join(root, 'runs');
  const invalid = ['', '../escape', '..', '.', '.hidden', '-leading', '_leading', 'a/b', 'a\\b', '/abs', 'has space', 'x/../y', 5, null, undefined, {}];
  for (const nightId of invalid) {
    await assert.rejects(
      appendLog({ runsDir, nightId, issue: 1, step: 's', result: 'r', now: () => 0 }),
      TypeError,
      `nightId=${JSON.stringify(nightId)}`,
    );
  }
  assert.deepEqual(await listOrEmpty(runsDir), []);
  assert.deepEqual((await fs.readdir(root)).filter((name) => name !== 'runs'), []);
});

test('NIGHT_ID_PATTERN and MAX_NIGHT_ID_LENGTH are the stated rule', () => {
  assert.equal(MAX_NIGHT_ID_LENGTH, 64);
  assert.ok(NIGHT_ID_PATTERN instanceof RegExp);
  assert.equal(NIGHT_ID_PATTERN.source, '^[A-Za-z0-9][A-Za-z0-9._-]*$');
  assert.ok(NIGHT_ID_PATTERN.test('night-2026-12-20'));
  assert.ok(!NIGHT_ID_PATTERN.test('-x'));
});

test('isNightId: the contract examples', () => {
  assert.equal(isNightId('night-2026-12-20'), true);
  assert.equal(isNightId('a/b'), false);
  assert.equal(isNightId('a'.repeat(65)), false);
});

test('isNightId: 1 to 64 characters of the pattern', () => {
  for (const good of ['a', '0', 'Z', 'A.b_c-D', 'trial-1', 'x.log', 'a'.repeat(64)]) assert.equal(isNightId(good), true, good);
  for (const bad of ['', '-a', '.a', '_a', 'a b', 'a\\b', 'a:b', 'nüit', '..', 'a\n', 'a'.repeat(65), 'a'.repeat(200)]) {
    assert.equal(isNightId(bad), false, JSON.stringify(bad));
  }
});

test('isNightId: the git branch-name rules', () => {
  for (const bad of ['a..b', 'x.', 'x.lock', 'x.LOCK', 'x.Lock', 'a...b', 'a.b..']) assert.equal(isNightId(bad), false, bad);
  for (const good of ['v1.2', 'unlock', 'lock', 'manual-2026-12-19', 'trial-2026-12-20', 'trial-2026-12-20b', 'night-2026-12-21']) {
    assert.equal(isNightId(good), true, good);
  }
  assert.equal(isNightId('trial-2026-12-20b'), true);
  assert.equal(isNightId('x.'), false);
});

test('appendLog: rejects a..b with a TypeError and writes nothing', async (t) => {
  const root = await makeTempDir(t);
  const runsDir = path.join(root, 'runs');
  await assert.rejects(appendLog({ runsDir, nightId: 'a..b', issue: 1, step: 's', result: 'r', now: () => 0 }), TypeError);
  assert.deepEqual(await listOrEmpty(runsDir), []);
});

test('isNightId: a value that is not a string is false, never a throw', () => {
  for (const bad of [undefined, null, 5, {}, ['night'], true, Symbol('n')]) assert.equal(isNightId(bad), false);
});

test('appendLog: a 64-character nightId is accepted and a 65-character one is a TypeError that writes nothing', async (t) => {
  const root = await makeTempDir(t);
  const runsDir = path.join(root, 'runs');
  const ok = await appendLog({ runsDir, nightId: 'n'.repeat(64), issue: 1, step: 's', result: 'r', now: () => 0 });
  assert.equal(ok.file, path.join(runsDir, `${'n'.repeat(64)}.log`));
  await assert.rejects(appendLog({ runsDir, nightId: 'n'.repeat(65), issue: 1, step: 's', result: 'r', now: () => 0 }), TypeError);
  assert.deepEqual(await fs.readdir(runsDir), [`${'n'.repeat(64)}.log`]);
});

test('appendLog: a path traversal nightId cannot create a file outside runsDir', async (t) => {
  const root = await makeTempDir(t);
  const runsDir = path.join(root, 'runs');
  await fs.mkdir(runsDir);
  await assert.rejects(
    appendLog({ runsDir, nightId: '../outside', issue: 1, step: 's', result: 'r', now: () => 0 }),
    TypeError,
  );
  assert.deepEqual((await fs.readdir(root)).sort(), ['runs']);
  assert.deepEqual(await fs.readdir(runsDir), []);
});

test('appendLog: rejects every formatLogLine error with a TypeError and writes nothing', async (t) => {
  const runsDir = path.join(await makeTempDir(t), 'runs');
  const good = { runsDir, nightId: 'night', issue: 1, step: 's', result: 'r', costUsd: 0, now: () => 0 };
  const bad = [
    { issue: 0 },
    { issue: -3 },
    { issue: 1.5 },
    { issue: '1' },
    { step: '' },
    { step: 'two words' },
    { step: 5 },
    { result: 5 },
    { result: null },
    { costUsd: -1 },
    { costUsd: NaN },
    { costUsd: Infinity },
    { now: () => NaN },
    { now: () => Infinity },
  ];
  for (const override of bad) {
    await assert.rejects(appendLog({ ...good, ...override }), TypeError, JSON.stringify(Object.keys(override)));
  }
  assert.deepEqual(await listOrEmpty(runsDir), []);
});

test('appendLog: an invalid entry does not touch lines already in the file', async (t) => {
  const runsDir = await makeTempDir(t);
  const ok = await appendLog({ runsDir, nightId: 'night', issue: 1, step: 's', result: 'r', now: () => 0 });
  await assert.rejects(appendLog({ runsDir, nightId: 'night', issue: 0, step: 's', result: 'r', now: () => 0 }), TypeError);
  assert.equal(await fs.readFile(ok.file, 'utf8'), `${ok.line}\n`);
});
