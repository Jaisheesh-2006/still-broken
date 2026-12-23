// Black-box tests for lintForkTest, written from its contract (JSDoc) only. A fake runner checks the command; the
// default runner runs a stand-in ESLint (test/fixtures/fork_lint/eslint.cjs) copied into a temp fork, never the real one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FORK_ESLINT_BIN, lintForkTest } from '../../src/tools/fork_lint.js';
import { minimalEnv } from '../../src/tools/worktree.js';

const FAKE_ESLINT = fileURLToPath(new URL('../fixtures/fork_lint/eslint.cjs', import.meta.url));
const PATH = 'test/nightshift/issue-929.test.js';
const TEXT = "const a = 1;\nit('x', () => { expect(a).toBe(1); });\n";

let tmp;
let forkDir;
let emptyFork;

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'still broken lint '));
  forkDir = path.join(tmp, 'fork clone');
  mkdirSync(path.join(forkDir, ...FORK_ESLINT_BIN.slice(0, -1)), { recursive: true });
  copyFileSync(FAKE_ESLINT, path.join(forkDir, ...FORK_ESLINT_BIN));
  emptyFork = path.join(tmp, 'fork without install');
  mkdirSync(emptyFork, { recursive: true });
});

after(async () => {
  await rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** An ESLint JSON report for one file. */
function report(messages, output) {
  const errorCount = messages.filter((m) => m.severity === 2).length;
  const result = { filePath: PATH, messages, errorCount, warningCount: messages.length - errorCount };
  if (output !== undefined) result.output = output;
  return JSON.stringify([result]);
}

/** A fake runner returning one fixed answer (or calling `answer`), recording every call. */
function fakeRun(answer = { code: 0, stdout: report([]), stderr: '' }) {
  const calls = [];
  const run = async (file, args, options) => {
    calls.push({ file, args, options });
    return typeof answer === 'function' ? answer(file, args, options) : answer;
  };
  return { run, calls };
}

const base = (extra = {}) => ({ text: TEXT, path: PATH, forkDir, ...extra });

// ---------- constants ----------

test('FORK_ESLINT_BIN is eslint 4\'s command-line entry, relative to the fork', () => {
  assert.deepEqual(FORK_ESLINT_BIN, ['node_modules', 'eslint', 'bin', 'eslint.js']);
});

// ---------- input errors ----------

test('lintForkTest throws TypeError for a bad text and never runs ESLint', async () => {
  for (const text of ['', 42, null, undefined, ['x']]) {
    const { run, calls } = fakeRun();
    await assert.rejects(lintForkTest(base({ text, run })), TypeError, `text ${JSON.stringify(text)}`);
    assert.equal(calls.length, 0);
  }
});

test('lintForkTest throws TypeError for a path that is not a relative /-separated fork path', async () => {
  const bad = [
    '', 42, null, undefined,
    'test\\nightshift\\issue-1.test.js',
    '/test/nightshift/issue-1.test.js',
    'test/../issue-1.test.js',
    './test/issue-1.test.js',
    'test/./issue-1.test.js',
    'test//issue-1.test.js',
    'test/nightshift/',
    '..',
    '.',
  ];
  for (const p of bad) {
    const { run, calls } = fakeRun();
    await assert.rejects(lintForkTest(base({ path: p, run })), TypeError, `path ${JSON.stringify(p)}`);
    assert.equal(calls.length, 0);
  }
});

test('lintForkTest throws TypeError when forkDir or nodeExe is not absolute', async () => {
  for (const dir of ['fork clone', 'relative/fork', '', 42, null, undefined]) {
    const { run, calls } = fakeRun();
    await assert.rejects(lintForkTest(base({ forkDir: dir, run })), TypeError, `forkDir ${JSON.stringify(dir)}`);
    assert.equal(calls.length, 0);
  }
  for (const exe of ['node', 'bin/node.exe', '', 42]) {
    const { run, calls } = fakeRun();
    await assert.rejects(lintForkTest(base({ nodeExe: exe, run })), TypeError, `nodeExe ${JSON.stringify(exe)}`);
    assert.equal(calls.length, 0);
  }
});

test('lintForkTest throws TypeError when run is not a function or timeoutMs not a positive integer', async () => {
  for (const run of ['execFile', 42, {}]) {
    await assert.rejects(lintForkTest(base({ run })), TypeError, `run ${JSON.stringify(run)}`);
  }
  for (const timeoutMs of [0, -1, 1.5, '1000', NaN, Infinity]) {
    const { run, calls } = fakeRun();
    await assert.rejects(lintForkTest(base({ timeoutMs, run })), TypeError, `timeoutMs ${String(timeoutMs)}`);
    assert.equal(calls.length, 0);
  }
});

// ---------- the command ----------

test('lintForkTest runs the fork\'s ESLint over stdin with the exact arguments and options', async () => {
  const { run, calls } = fakeRun();
  const nodeExe = path.join(tmp, 'bin', 'node.exe');
  await lintForkTest({ text: TEXT, path: PATH, forkDir, nodeExe, run, timeoutMs: 5000 });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.file, nodeExe);
  assert.equal(call.args.length, 7);
  assert.equal(path.resolve(call.args[0]), path.join(forkDir, ...FORK_ESLINT_BIN));
  assert.deepEqual(call.args.slice(1), ['--stdin', '--stdin-filename', PATH, '--fix-dry-run', '--format', 'json']);
  assert.equal(call.options.cwd, forkDir);
  assert.equal(call.options.input, TEXT);
  assert.deepEqual(call.options.env, minimalEnv(process.env));
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.timeout, 5000);
});

test('lintForkTest defaults nodeExe to process.execPath and timeoutMs to 120000', async () => {
  const { run, calls } = fakeRun();
  await lintForkTest(base({ run }));
  assert.equal(calls[0].file, process.execPath);
  assert.equal(calls[0].options.timeout, 120000);
});

// ---------- results ----------

test('lintForkTest returns ESLint\'s fixed text when it fixed something (contract example 1)', async () => {
  const fixedText = "const a = 1\nit('x', () => { expect(a).toBe(1) })\n";
  const { run } = fakeRun({ code: 0, stdout: report([], fixedText), stderr: '' });
  const out = await lintForkTest(base({ run }));
  assert.deepEqual(out, { ok: true, text: fixedText, fixed: true, errors: [] });
});

test('lintForkTest returns the text unchanged when ESLint fixed nothing', async () => {
  const { run } = fakeRun({ code: 0, stdout: report([]), stderr: '' });
  const out = await lintForkTest(base({ run }));
  assert.deepEqual(out, { ok: true, text: TEXT, fixed: false, errors: [] });
});

test('lintForkTest keeps severity-2 errors in ESLint\'s order and drops warnings (contract example 2)', async () => {
  const messages = [
    { ruleId: 'no-unused-vars', severity: 2, line: 1, column: 7, message: "'unused' is assigned a value but never used." },
    { ruleId: 'no-console', severity: 1, line: 2, column: 1, message: 'Unexpected console statement.' },
    { ruleId: 'no-undef', severity: 2, line: 3, column: 2, message: "'foo' is not defined." },
  ];
  const { run } = fakeRun({ code: 1, stdout: report(messages, 'const unused = 1\n'), stderr: '' });
  const out = await lintForkTest(base({ text: 'let unused = 1\n', run }));
  assert.deepEqual(out, {
    ok: false,
    fixed: true,
    text: 'const unused = 1\n',
    errors: [
      { rule: 'no-unused-vars', line: 1, column: 7, message: "'unused' is assigned a value but never used." },
      { rule: 'no-undef', line: 3, column: 2, message: "'foo' is not defined." },
    ],
  });
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(out))), JSON.stringify(out), 'plain JSON');
});

test('lintForkTest is ok with warnings only', async () => {
  const messages = [{ ruleId: 'no-console', severity: 1, line: 1, column: 1, message: 'Unexpected console statement.' }];
  const { run } = fakeRun({ code: 0, stdout: report(messages), stderr: '' });
  const out = await lintForkTest(base({ run }));
  assert.deepEqual(out, { ok: true, text: TEXT, fixed: false, errors: [] });
});

test('lintForkTest names a fatal message without a ruleId \'parse_error\'', async () => {
  const messages = [
    { ruleId: null, fatal: true, severity: 2, line: 3, column: 5, message: 'Parsing error: Unexpected token )' },
    { fatal: true, severity: 2, message: 'Parsing error: no position' },
  ];
  const { run } = fakeRun({ code: 1, stdout: report(messages), stderr: '' });
  const out = await lintForkTest(base({ run }));
  assert.equal(out.ok, false);
  assert.equal(out.fixed, false);
  assert.equal(out.text, TEXT);
  assert.deepEqual(out.errors, [
    { rule: 'parse_error', line: 3, column: 5, message: 'Parsing error: Unexpected token )' },
    { rule: 'parse_error', line: null, column: null, message: 'Parsing error: no position' },
  ]);
});

// ---------- ESLint did not run ----------

test('lintForkTest throws eslint_failed:<code>:<first stderr line> for an exit code other than 0 or 1', async () => {
  const { run } = fakeRun({ code: 2, stdout: '', stderr: 'Oops! Something went wrong.\nat line 2\n' });
  await assert.rejects(lintForkTest(base({ run })), (err) => {
    assert.ok(!(err instanceof TypeError));
    assert.equal(err.message, 'eslint_failed:2:Oops! Something went wrong.');
    return true;
  });
  const killed = fakeRun({ code: null, stdout: '', stderr: 'killed\n' });
  await assert.rejects(lintForkTest(base({ run: killed.run })), /^Error: eslint_failed:null:killed$/);
});

test('lintForkTest throws eslint_output_invalid:<first stderr line> when stdout is not a report', async () => {
  const outputs = ['not json', '', '{}', '[]', '[{}]', '[{"messages": null}]', '"text"'];
  for (const stdout of outputs) {
    for (const code of [0, 1]) {
      const { run } = fakeRun({ code, stdout, stderr: 'warn: odd\nmore\n' });
      await assert.rejects(lintForkTest(base({ run })), (err) => {
        assert.ok(!(err instanceof TypeError), `stdout ${JSON.stringify(stdout)}`);
        assert.equal(err.message, 'eslint_output_invalid:warn: odd', `stdout ${JSON.stringify(stdout)}`);
        return true;
      });
    }
  }
});

test('lintForkTest passes a rejecting run through', async () => {
  const boom = new Error('spawn ENOENT');
  const run = async () => {
    throw boom;
  };
  await assert.rejects(lintForkTest(base({ run })), (err) => err === boom);
});

// ---------- the default runner (a stand-in ESLint, never the real one) ----------

test('default runner: writes the text to stdin and returns the fixed text', async () => {
  const out = await lintForkTest({ text: TEXT, path: PATH, forkDir, nodeExe: process.execPath });
  // The stand-in only drops a ';' at the end of a line.
  assert.deepEqual(out, { ok: true, fixed: true, errors: [], text: "const a = 1\nit('x', () => { expect(a).toBe(1); })\n" });
});

test('default runner: an error left (exit 1) is a lint error, a warning is dropped', async () => {
  const out = await lintForkTest({ text: 'let unused = 1\nconsole.log(2)\n', path: PATH, forkDir, nodeExe: process.execPath });
  assert.deepEqual(out, {
    ok: false,
    fixed: false,
    text: 'let unused = 1\nconsole.log(2)\n',
    errors: [{ rule: 'no-unused-vars', line: 1, column: 5, message: "'unused' is assigned a value but never used." }],
  });
});

test('default runner: a crashed ESLint is eslint_failed with its first stderr line', async () => {
  await assert.rejects(
    lintForkTest({ text: '// FAKE_EXIT_2\n', path: PATH, forkDir, nodeExe: process.execPath }),
    (err) => err.message === 'eslint_failed:2:Oops! Something went wrong.',
  );
});

test('default runner: output that is not a report is eslint_output_invalid', async () => {
  await assert.rejects(
    lintForkTest({ text: '// FAKE_NOT_JSON\n', path: PATH, forkDir, nodeExe: process.execPath }),
    (err) => err.message === 'eslint_output_invalid:fake: no report',
  );
});

test('default runner: a fork without node_modules is an Error, never a lint result', async () => {
  await assert.rejects(
    lintForkTest({ text: TEXT, path: PATH, forkDir: emptyFork, nodeExe: process.execPath, timeoutMs: 30000 }),
    (err) => !(err instanceof TypeError) && /^eslint_(failed|output_invalid):/.test(err.message),
  );
});

// ---------- no run given: the default is worktree.js's defaultRun, which writes stdin and closes it ----------

test('no run given: a fake ESLint that reads stdin to its end finishes well inside the timeout', async () => {
  const started = Date.now();
  const out = await lintForkTest({ text: TEXT, path: PATH, forkDir, timeoutMs: 60000 });
  const took = Date.now() - started;
  assert.ok(took < 30000, `took ${took} ms: stdin was left open until the timeout`);
  assert.deepEqual(out, { ok: true, fixed: true, errors: [], text: "const a = 1\nit('x', () => { expect(a).toBe(1); })\n" });
});

test('no run given: a large text reaches ESLint whole and comes back fixed', async () => {
  const text = 'const a = 1;\n'.repeat(50_000);
  const out = await lintForkTest({ text, path: PATH, forkDir, timeoutMs: 60000 });
  assert.equal(out.ok, true);
  assert.equal(out.fixed, true);
  assert.equal(out.text, 'const a = 1\n'.repeat(50_000));
});

test('no run given: an error left is a lint error, not a timeout', async () => {
  const out = await lintForkTest({ text: 'let unused = 1;\n', path: PATH, forkDir, timeoutMs: 60000 });
  assert.deepEqual(out, {
    ok: false,
    fixed: true,
    text: 'let unused = 1\n',
    errors: [{ rule: 'no-unused-vars', line: 1, column: 5, message: "'unused' is assigned a value but never used." }],
  });
});
