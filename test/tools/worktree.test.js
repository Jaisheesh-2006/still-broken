import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_WORK_ROOT,
  PROJECT_ROOT,
  defaultRun,
  minimalEnv,
  prepareWorktree,
  removeWorktree,
  resetWorktree,
} from '../../src/tools/worktree.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const slash = (p) => p.replaceAll('\\', '/');
const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
const fail = (code, stderr) => ({ code, stdout: '', stderr });

/** A scratch area outside the project (with a space, like the dev machine): a fork clone folder and a work root. */
async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'worktree test '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const forkDir = path.join(root, 'fork clone');
  await mkdir(forkDir);
  const workRoot = path.join(root, 'work');
  return { root, forkDir, workRoot, dir: path.join(workRoot, 'issue-929') };
}

/**
 * A fake runner: `handler(args, options)` returns the result for each git call (default: success, empty output).
 * Records every call; never spawns anything.
 */
function fakeRun(handler = () => ok()) {
  const calls = [];
  const run = async (file, args, options) => {
    calls.push({ file, args: [...args], options, dirExisted: options?.cwd ? existsSync(options.cwd) : undefined });
    if (file !== 'git') throw new Error(`unexpected file ${file}`);
    return handler(args, options);
  };
  return { run, calls };
}

const porcelain = (...dirs) =>
  dirs.map((d, i) => `worktree ${slash(d)}\nHEAD ${'a'.repeat(40)}\n${i === 0 ? 'branch refs/heads/dev' : 'detached'}\n`).join('\n');

function assertGitCalls(calls, expected) {
  assert.deepEqual(
    calls.map((c) => ({ file: c.file, args: c.args, cwd: c.options.cwd })),
    expected.map(([args, cwd]) => ({ file: 'git', args, cwd })),
  );
  for (const c of calls) assert.deepEqual(c.options.env, minimalEnv(process.env));
}

const isPlainError = (err) => err instanceof Error && !(err instanceof TypeError);

// ---------- constants and minimalEnv ----------

test('PROJECT_ROOT is the repo root and DEFAULT_WORK_ROOT is its .cache/work', () => {
  assert.equal(path.resolve(PROJECT_ROOT), REPO_ROOT);
  assert.equal(DEFAULT_WORK_ROOT, path.join(PROJECT_ROOT, '.cache', 'work'));
});

test('minimalEnv drops tokens and secrets and only copies keys from the source', () => {
  const source = {
    PATH: 'C:\\bin',
    SystemRoot: 'C:\\Windows',
    GITHUB_TOKEN: 'ghp_secret',
    SONAR_TOKEN: 'sq_secret',
    TIRION_API_KEY: 'k',
    AWS_SECRET_ACCESS_KEY: 's',
  };
  const env = minimalEnv(source);
  assert.equal(typeof env, 'object');
  for (const key of ['GITHUB_TOKEN', 'SONAR_TOKEN', 'TIRION_API_KEY', 'AWS_SECRET_ACCESS_KEY']) {
    assert.ok(!(key in env), key);
  }
  for (const [key, value] of Object.entries(env)) assert.equal(value, source[key], key);
  assert.ok(Object.values(env).every((v) => !String(v).includes('secret')));
});

test('minimalEnv defaults to process.env', () => {
  const env = minimalEnv();
  for (const [key, value] of Object.entries(env)) assert.equal(value, process.env[key], key);
});

// ---------- defaultRun (spawns only node itself) ----------

test('defaultRun resolves for a zero exit with stdout', async () => {
  const result = await defaultRun(process.execPath, ['-e', 'process.stdout.write("hi")']);
  assert.deepEqual(result, { code: 0, stdout: 'hi', stderr: '' });
});

test('defaultRun resolves for a non-zero exit with the exit code', async () => {
  const result = await defaultRun(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(3)']);
  assert.equal(result.code, 3);
  assert.equal(result.stderr, 'bad');
  assert.equal(result.stdout, '');
});

test('defaultRun resolves with code null on timeout', async () => {
  const result = await defaultRun(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeout: 300 });
  assert.equal(result.code, null);
});

test('defaultRun rejects when the executable cannot be started', async () => {
  await assert.rejects(defaultRun(path.join(os.tmpdir(), 'no such exe 12345.exe'), []), Error);
});

test('defaultRun gives the child a minimal env by default (no tokens)', async (t) => {
  const before = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'ghp_should_not_leak';
  t.after(() => {
    if (before === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = before;
  });
  const result = await defaultRun(process.execPath, ['-e', 'process.stdout.write(String(process.env.GITHUB_TOKEN))']);
  assert.equal(result.stdout, 'undefined');
});

// ---------- defaultRun options.input (real node children, scripts in a temp folder whose name has a space) ----------

const STDIN_SCRIPTS = {
  // Reads stdin to its end, then prints what it got.
  'reader.cjs': [
    'const chunks = [];',
    "process.stdin.on('data', (c) => chunks.push(c));",
    "process.stdin.on('end', () => {",
    "  const text = Buffer.concat(chunks).toString('utf8');",
    '  process.stdout.write(JSON.stringify({ text, bytes: Buffer.byteLength(text), cwd: process.cwd(), token: String(process.env.GITHUB_TOKEN) }));',
    '});',
  ].join('\n'),
  // Says whether stdin reached its end within 500 ms ('ended') or is still open ('open'), then exits.
  'sniff.cjs': [
    "let state = 'open';",
    "process.stdin.on('data', () => {});",
    "process.stdin.on('end', () => { state = 'ended'; });",
    'setTimeout(() => { process.stdout.write(state); process.exit(0); }, 500);',
  ].join('\n'),
  // Writes a marker file (argv[2]) to show it started.
  'marker.cjs': "require('node:fs').writeFileSync(process.argv[2], 'started');",
  // Exits at once with argv[2] as its code, never reading stdin.
  'early.cjs': "process.stdout.write('bye'); process.exit(Number(process.argv[2] || 0));",
};

async function stdinSetup(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'default run stdin '));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const [name, source] of Object.entries(STDIN_SCRIPTS)) await writeFile(path.join(dir, name), source);
  return { dir, script: (name) => path.join(dir, name) };
}

test('defaultRun: options.input reaches the child\'s stdin as UTF-8, and stdin is closed (contract example)', async (t) => {
  const { script } = await stdinSetup(t);
  const text = 'héllo wörld ✓\nline two\n';
  const started = Date.now();
  const result = await defaultRun(process.execPath, [script('reader.cjs')], { input: text, timeout: 30000 });
  assert.ok(Date.now() - started < 20000, 'the child got the end of stdin and finished well before the timeout');
  assert.equal(result.code, 0);
  assert.equal(result.stderr, '');
  const got = JSON.parse(result.stdout);
  assert.equal(got.text, text);
  assert.equal(got.bytes, Buffer.byteLength(text, 'utf8'));
});

test('defaultRun: the contract example pipes stdin to stdout', async () => {
  const result = await defaultRun(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { input: 'hi', timeout: 30000 });
  assert.deepEqual(result, { code: 0, stdout: 'hi', stderr: '' });
});

test('defaultRun: an empty input is written and closed too', async (t) => {
  const { script } = await stdinSetup(t);
  const result = await defaultRun(process.execPath, [script('sniff.cjs')], { input: '', timeout: 30000 });
  assert.deepEqual(result, { code: 0, stdout: 'ended', stderr: '' });
});

test('defaultRun: a large input arrives whole', async (t) => {
  const { script } = await stdinSetup(t);
  const text = 'const a = 1;\n'.repeat(200_000);
  const result = await defaultRun(process.execPath, [script('reader.cjs')], { input: text, timeout: 60000 });
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.stdout).bytes, Buffer.byteLength(text));
});

test('defaultRun: with input, the other options and defaults still apply (cwd, minimal env)', async (t) => {
  const { dir, script } = await stdinSetup(t);
  const before = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = 'ghp_should_not_leak';
  t.after(() => {
    if (before === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = before;
  });
  const result = await defaultRun(process.execPath, [script('reader.cjs')], { input: 'x', cwd: dir, timeout: 30000 });
  const got = JSON.parse(result.stdout);
  assert.equal(got.text, 'x');
  assert.equal(path.resolve(got.cwd).toLowerCase(), path.resolve(dir).toLowerCase());
  assert.equal(got.token, 'undefined');
});

test('defaultRun: without input, stdin is left as execFile opens it (not closed) and the run is as before', async (t) => {
  const { script } = await stdinSetup(t);
  const result = await defaultRun(process.execPath, [script('sniff.cjs')], { timeout: 30000 });
  assert.deepEqual(result, { code: 0, stdout: 'open', stderr: '' });
  const early = await defaultRun(process.execPath, [script('early.cjs'), '4']);
  assert.deepEqual(early, { code: 4, stdout: 'bye', stderr: '' });
});

test('defaultRun: an input that is not a string rejects with the TypeError and starts nothing', async (t) => {
  const { dir, script } = await stdinSetup(t);
  for (const [i, input] of [42, {}, ['x'], Buffer.from('x'), true].entries()) {
    const marker = path.join(dir, `started-${i}.txt`);
    let pending;
    assert.doesNotThrow(() => { pending = defaultRun(process.execPath, [script('marker.cjs'), marker], { input }); }, 'it rejects, never throws');
    await assert.rejects(pending, (err) => err instanceof TypeError && err.message === 'options.input must be a string', String(input));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(existsSync(marker), false, `nothing was started for ${JSON.stringify(input)}`);
  }
  // The marker script itself works, so its absence above means it never ran.
  const marker = path.join(dir, 'started-ok.txt');
  await defaultRun(process.execPath, [script('marker.cjs'), marker]);
  assert.equal(existsSync(marker), true);
});

test('defaultRun: a child that exits without reading its input still resolves (EPIPE ignored)', async (t) => {
  const { script } = await stdinSetup(t);
  const big = 'x'.repeat(8 * 1024 * 1024);
  for (const code of [0, 3]) {
    const result = await defaultRun(process.execPath, [script('early.cjs'), String(code)], { input: big, timeout: 60000 });
    assert.equal(result.code, code);
    assert.equal(result.stdout, 'bye');
  }
  const small = await defaultRun(process.execPath, [script('early.cjs')], { input: 'tiny', timeout: 30000 });
  assert.deepEqual(small, { code: 0, stdout: 'bye', stderr: '' });
});

// ---------- prepareWorktree ----------

test('prepareWorktree: new worktree → created (list, prune, add), workRoot made', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  const { run, calls } = fakeRun((args) => (args[1] === 'list' ? ok(porcelain(forkDir)) : ok()));
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.deepEqual(result, { outcome: 'created', dir, ref: 'dev' });
  assertGitCalls(calls, [
    [['worktree', 'list', '--porcelain'], forkDir],
    [['worktree', 'prune'], forkDir],
    [['worktree', 'add', '--detach', '--force', dir, 'dev'], forkDir],
  ]);
  assert.ok(existsSync(workRoot));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('prepareWorktree: explicit ref is passed to add and returned', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  const { run, calls } = fakeRun((args) => (args[1] === 'list' ? ok(porcelain(forkDir)) : ok()));
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, ref: 'v1.8.0', run });
  assert.deepEqual(result, { outcome: 'created', dir, ref: 'v1.8.0' });
  assert.deepEqual(calls.at(-1).args, ['worktree', 'add', '--detach', '--force', dir, 'v1.8.0']);
});

test('prepareWorktree: existing valid worktree → reused, no prune/add/checkout', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  await mkdir(dir, { recursive: true });
  const { run, calls } = fakeRun((args) => {
    if (args[1] === 'list') return ok(porcelain(forkDir, dir));
    if (args[0] === 'rev-parse') return ok(`${slash(dir)}\n`);
    return ok();
  });
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.deepEqual(result, { outcome: 'reused', dir, ref: 'dev' });
  assertGitCalls(calls, [
    [['worktree', 'list', '--porcelain'], forkDir],
    [['rev-parse', '--show-toplevel'], dir],
  ]);
});

test('prepareWorktree: leftover folder not registered → deleted and recreated', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'junk.txt'), 'left over');
  const { run, calls } = fakeRun((args) => (args[1] === 'list' ? ok(porcelain(forkDir)) : ok()));
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.deepEqual(result, { outcome: 'recreated', dir, ref: 'dev' });
  assert.deepEqual(calls.at(-2).args, ['worktree', 'prune']);
  assert.deepEqual(calls.at(-1).args, ['worktree', 'add', '--detach', '--force', dir, 'dev']);
  assert.ok(!existsSync(path.join(dir, 'junk.txt')), 'leftover contents deleted');
});

test('prepareWorktree: listed folder whose top level is elsewhere → recreated', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'junk.txt'), 'x');
  const { run, calls } = fakeRun((args) => {
    if (args[1] === 'list') return ok(porcelain(forkDir, dir));
    if (args[0] === 'rev-parse') return ok(`${slash(forkDir)}\n`);
    return ok();
  });
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.deepEqual(result, { outcome: 'recreated', dir, ref: 'dev' });
  assert.deepEqual(calls.at(-1).args, ['worktree', 'add', '--detach', '--force', dir, 'dev']);
  assert.ok(!existsSync(path.join(dir, 'junk.txt')));
});

test('prepareWorktree: listed folder where rev-parse fails → recreated', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  await mkdir(dir, { recursive: true });
  const { run } = fakeRun((args) => {
    if (args[1] === 'list') return ok(porcelain(forkDir, dir));
    if (args[0] === 'rev-parse') return fail(128, 'fatal: not a git repository');
    return ok();
  });
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.deepEqual(result, { outcome: 'recreated', dir, ref: 'dev' });
});

test('prepareWorktree: stale registration (listed, folder gone) → prune then created', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  const { run, calls } = fakeRun((args) => (args[1] === 'list' ? ok(porcelain(forkDir, dir)) : ok()));
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.deepEqual(result, { outcome: 'created', dir, ref: 'dev' });
  assertGitCalls(calls, [
    [['worktree', 'list', '--porcelain'], forkDir],
    [['worktree', 'prune'], forkDir],
    [['worktree', 'add', '--detach', '--force', dir, 'dev'], forkDir],
  ]);
});

test('prepareWorktree: rerun after created → reused (idempotent)', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  let registered = false;
  const { run } = fakeRun(async (args) => {
    if (args[1] === 'list') return ok(registered ? porcelain(forkDir, dir) : porcelain(forkDir));
    if (args[1] === 'add') {
      await mkdir(dir, { recursive: true });
      registered = true;
    }
    if (args[0] === 'rev-parse') return ok(`${slash(dir)}\n`);
    return ok();
  });
  assert.equal((await prepareWorktree({ forkDir, workRoot, issue: 929, run })).outcome, 'created');
  assert.deepEqual(await prepareWorktree({ forkDir, workRoot, issue: 929, run }), { outcome: 'reused', dir, ref: 'dev' });
});

for (const [step, matcher] of [
  ['list', (args) => args[1] === 'list'],
  ['prune', (args) => args[1] === 'prune'],
  ['add', (args) => args[1] === 'add'],
]) {
  test(`prepareWorktree: ${step} exits non-zero → failed, step '${step}'`, async (t) => {
    const { forkDir, workRoot, dir } = await setup(t);
    const { run, calls } = fakeRun((args) => {
      if (matcher(args)) return fail(128, `  fatal: ${step} went wrong\r\n`);
      return args[1] === 'list' ? ok(porcelain(forkDir)) : ok();
    });
    const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
    assert.deepEqual(result, {
      outcome: 'failed',
      dir,
      ref: 'dev',
      reason: 'git_failed',
      step,
      code: 128,
      stderr: `fatal: ${step} went wrong`,
    });
    assert.ok(matcher(calls.at(-1).args), 'stops at the failing step');
  });
}

test('prepareWorktree: unknown ref → failed at add (contract example)', async (t) => {
  const { forkDir, workRoot, dir } = await setup(t);
  const { run } = fakeRun((args) => {
    if (args[1] === 'list') return ok(porcelain(forkDir));
    if (args[1] === 'add') return fail(128, 'fatal: invalid reference: no-such-ref\n');
    return ok();
  });
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, ref: 'no-such-ref', run });
  assert.deepEqual(result, {
    outcome: 'failed',
    dir,
    ref: 'no-such-ref',
    reason: 'git_failed',
    step: 'add',
    code: 128,
    stderr: 'fatal: invalid reference: no-such-ref',
  });
});

test('prepareWorktree: a timed-out git (code null) is reported as failed with code null', async (t) => {
  const { forkDir, workRoot } = await setup(t);
  const { run } = fakeRun(() => ({ code: null, stdout: '', stderr: '' }));
  const result = await prepareWorktree({ forkDir, workRoot, issue: 929, run });
  assert.equal(result.outcome, 'failed');
  assert.equal(result.step, 'list');
  assert.equal(result.code, null);
});

for (const issue of [0, -3, 1.5, '929', Number.NaN, undefined]) {
  test(`prepareWorktree: issue ${String(issue)} → TypeError`, async (t) => {
    const { forkDir, workRoot } = await setup(t);
    const { run, calls } = fakeRun();
    await assert.rejects(prepareWorktree({ forkDir, workRoot, issue, run }), TypeError);
    assert.equal(calls.length, 0);
  });
}

for (const [label, patch] of [
  ['forkDir empty', { forkDir: '' }],
  ['forkDir not a string', { forkDir: 42 }],
  ['workRoot empty', { workRoot: '   ' }],
  ['ref empty', { ref: '' }],
  ['ref not a string', { ref: 7 }],
  ['ref starting with -', { ref: '--upload-pack=evil' }],
  ['ref "-b"', { ref: '-b' }],
  ['run not a function', { run: 'git' }],
]) {
  test(`prepareWorktree: ${label} → TypeError`, async (t) => {
    const s = await setup(t);
    const { run, calls } = fakeRun();
    await assert.rejects(prepareWorktree({ forkDir: s.forkDir, workRoot: s.workRoot, issue: 929, run, ...patch }), TypeError);
    assert.equal(calls.length, 0);
  });
}

for (const [label, patch] of [
  ['forkDir is the project root', () => ({ forkDir: PROJECT_ROOT })],
  ['forkDir inside the project', () => ({ forkDir: path.join(PROJECT_ROOT, 'src') })],
  ['workRoot inside the project outside .cache/work', () => ({ workRoot: path.join(PROJECT_ROOT, 'test', 'tmp-work') })],
  ['workRoot is the project root', () => ({ workRoot: PROJECT_ROOT })],
  ['workRoot is .cache (not .cache/work)', () => ({ workRoot: path.join(PROJECT_ROOT, '.cache') })],
  ['workRoot in a project folder named ..cache', () => ({ workRoot: path.join(PROJECT_ROOT, '..cache', 'x') })],
  ['workRoot in a project folder named ..work', () => ({ workRoot: path.join(PROJECT_ROOT, '..work') })],
]) {
  test(`prepareWorktree: ${label} → Error, git never runs`, async (t) => {
    const s = await setup(t);
    const { run, calls } = fakeRun();
    await assert.rejects(prepareWorktree({ forkDir: s.forkDir, workRoot: s.workRoot, issue: 929, run, ...patch() }), isPlainError);
    assert.equal(calls.length, 0);
  });
}

test('prepareWorktree: a ..cache workRoot inside the project is never created', async (t) => {
  const s = await setup(t);
  const { run } = fakeRun();
  const workRoot = path.join(PROJECT_ROOT, '..cache-never-created', 'x');
  await assert.rejects(prepareWorktree({ forkDir: s.forkDir, workRoot, issue: 929, run }), isPlainError);
  assert.equal(existsSync(path.join(PROJECT_ROOT, '..cache-never-created')), false);
});

test('prepareWorktree: a real \'..\' path that leads outside the project is allowed', async (t) => {
  const s = await setup(t);
  const { run, calls } = fakeRun((args) => (args[0] === 'worktree' && args[1] === 'list' ? ok(porcelain(s.forkDir)) : ok()));
  const workRoot = [s.root, 'sub', '..', 'work'].join(path.sep); // not normalised: holds a real '..' segment
  const out = await prepareWorktree({ forkDir: s.forkDir, workRoot, issue: 929, run });
  assert.equal(out.outcome, 'created');
  assert.equal(out.dir, path.join(s.root, 'work', 'issue-929'));
  assert.ok(calls.length > 0, 'git ran');
});

test('resetWorktree: a dir beside the project (a real ..) is outside it: missing → dirty absent, run not called', async () => {
  const { run, calls } = fakeRun();
  const dir = path.join(PROJECT_ROOT, '..', 'nightshift-no-such-sibling-929');
  const out = await resetWorktree({ dir, run });
  assert.equal(out.outcome, 'dirty');
  assert.equal(out.reason, 'absent');
  assert.equal(calls.length, 0);
});

test('prepareWorktree: forkDir missing → Error', async (t) => {
  const { root, workRoot } = await setup(t);
  const { run, calls } = fakeRun();
  await assert.rejects(prepareWorktree({ forkDir: path.join(root, 'nope'), workRoot, issue: 929, run }), isPlainError);
  assert.equal(calls.length, 0);
});

for (const bad of [null, undefined, 'ok', 0]) {
  test(`prepareWorktree: run resolving to ${String(bad)} → Error`, async (t) => {
    const { forkDir, workRoot } = await setup(t);
    await assert.rejects(prepareWorktree({ forkDir, workRoot, issue: 929, run: async () => bad }), Error);
  });
}

// ---------- resetWorktree ----------

const revParseArgs = ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'];

function linkedRevParse(forkDir, dir, top = dir) {
  return ok(`${slash(top)}\n${slash(path.join(forkDir, '.git', 'worktrees', 'issue-929'))}\n${slash(path.join(forkDir, '.git'))}\n`);
}

async function setupWorktree(t) {
  const s = await setup(t);
  await mkdir(s.dir, { recursive: true });
  return s;
}

test('resetWorktree: clean worktree → clean (rev-parse, reset, clean, status)', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  const { run, calls } = fakeRun((args) => (args[0] === 'rev-parse' ? linkedRevParse(forkDir, dir) : ok()));
  const result = await resetWorktree({ dir, run });
  assert.deepEqual(result, { outcome: 'clean', dir });
  assertGitCalls(calls, [
    [revParseArgs, dir],
    [['reset', '--hard'], dir],
    [['clean', '-fdx'], dir],
    [['status', '--porcelain'], dir],
  ]);
});

test('resetWorktree: missing folder → dirty/absent, run not called', async (t) => {
  const { dir } = await setup(t);
  const { run, calls } = fakeRun();
  assert.deepEqual(await resetWorktree({ dir, run }), { outcome: 'dirty', dir, reason: 'absent' });
  assert.equal(calls.length, 0);
});

test('resetWorktree: a missing dir under .cache/work/ is allowed → absent', async () => {
  const dir = path.join(DEFAULT_WORK_ROOT, 'issue-999999999-test-absent');
  const { run, calls } = fakeRun();
  assert.deepEqual(await resetWorktree({ dir, run }), { outcome: 'dirty', dir, reason: 'absent' });
  assert.equal(calls.length, 0);
});

test('resetWorktree: changes left after cleaning → dirty/changes_left with non-empty lines', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  const { run } = fakeRun((args) => {
    if (args[0] === 'rev-parse') return linkedRevParse(forkDir, dir);
    if (args[0] === 'status') return ok('?? locked.txt\n\nM  src/index.js\n');
    return ok();
  });
  assert.deepEqual(await resetWorktree({ dir, run }), {
    outcome: 'dirty',
    dir,
    reason: 'changes_left',
    changes: ['?? locked.txt', 'M  src/index.js'],
  });
});

for (const step of ['reset', 'clean', 'status']) {
  test(`resetWorktree: ${step} exits non-zero → dirty/git_failed step '${step}'`, async (t) => {
    const { forkDir, dir } = await setupWorktree(t);
    const { run, calls } = fakeRun((args) => {
      if (args[0] === 'rev-parse') return linkedRevParse(forkDir, dir);
      if (args[0] === step) return fail(1, `error: ${step} failed\n`);
      return ok();
    });
    assert.deepEqual(await resetWorktree({ dir, run }), {
      outcome: 'dirty',
      dir,
      reason: 'git_failed',
      step,
      code: 1,
      stderr: `error: ${step} failed`,
    });
    assert.equal(calls.at(-1).args[0], step, 'stops at the first failure');
  });
}

for (const [label, handler] of [
  ['a plain folder (rev-parse fails)', () => fail(128, 'fatal: not a git repository')],
  ['a subfolder of a worktree (top level is elsewhere)', (forkDir, dir) => linkedRevParse(forkDir, dir, path.dirname(dir))],
  [
    "the fork's main checkout (git-dir equals git-common-dir)",
    (forkDir, dir) => ok(`${slash(dir)}\n${slash(path.join(forkDir, '.git'))}\n${slash(path.join(forkDir, '.git'))}\n`),
  ],
]) {
  test(`resetWorktree: ${label} → throws, nothing reset`, async (t) => {
    const { forkDir, dir } = await setupWorktree(t);
    const { run, calls } = fakeRun((args) => (args[0] === 'rev-parse' ? handler(forkDir, dir) : ok()));
    await assert.rejects(resetWorktree({ dir, run }), isPlainError);
    assert.deepEqual(calls.map((c) => c.args[0]), ['rev-parse']);
  });
}

for (const [label, input, kind] of [
  ['dir empty', { dir: '' }, TypeError],
  ['dir not a string', { dir: 5 }, TypeError],
  ['dir inside the project', { dir: path.join(PROJECT_ROOT, 'src') }, isPlainError],
  ['dir is the project root', { dir: PROJECT_ROOT }, isPlainError],
  ['dir in a project folder named ..cache', { dir: path.join(PROJECT_ROOT, '..cache', 'x') }, isPlainError],
  ['dir is a project folder named ..x', { dir: path.join(PROJECT_ROOT, '..x') }, isPlainError],
]) {
  test(`resetWorktree: ${label} → throws`, async () => {
    const { run, calls } = fakeRun();
    await assert.rejects(resetWorktree({ ...input, run }), kind);
    assert.equal(calls.length, 0);
  });
}

test('resetWorktree: run not a function → TypeError', async (t) => {
  const { dir } = await setupWorktree(t);
  await assert.rejects(resetWorktree({ dir, run: {} }), TypeError);
});

test('resetWorktree: run resolving to a non-object → Error', async (t) => {
  const { dir } = await setupWorktree(t);
  await assert.rejects(resetWorktree({ dir, run: async () => 'nope' }), Error);
});

// ---------- removeWorktree ----------

test('removeWorktree: existing worktree → remove then prune → removed', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  const { run, calls } = fakeRun();
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), { outcome: 'removed', dir });
  assertGitCalls(calls, [
    [['worktree', 'remove', '--force', dir], forkDir],
    [['worktree', 'prune'], forkDir],
  ]);
});

test('removeWorktree: missing folder → prune only → absent', async (t) => {
  const { forkDir, dir } = await setup(t);
  const { run, calls } = fakeRun();
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), { outcome: 'absent', dir });
  assertGitCalls(calls, [[['worktree', 'prune'], forkDir]]);
});

test('removeWorktree: rerun after removed → absent (idempotent)', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  const { run } = fakeRun(async (args) => {
    if (args[1] === 'remove') await rm(dir, { recursive: true, force: true });
    return ok();
  });
  assert.equal((await removeWorktree({ forkDir, dir, run })).outcome, 'removed');
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), { outcome: 'absent', dir });
});

test('removeWorktree: a missing dir under .cache/work/ is allowed → absent', async (t) => {
  const { forkDir } = await setup(t);
  const dir = path.join(DEFAULT_WORK_ROOT, 'issue-999999999-test-absent');
  const { run } = fakeRun();
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), { outcome: 'absent', dir });
});

test('removeWorktree: missing folder and prune fails → failed step prune', async (t) => {
  const { forkDir, dir } = await setup(t);
  const { run } = fakeRun(() => fail(1, 'error: prune\n'));
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), {
    outcome: 'failed',
    dir,
    reason: 'git_failed',
    step: 'prune',
    code: 1,
    stderr: 'error: prune',
  });
});

test('removeWorktree: remove fails (plain folder) → failed step remove, folder kept', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  await writeFile(path.join(dir, 'keep.txt'), 'x');
  const stderr = `fatal: '${slash(dir)}' is not a working tree`;
  const { run, calls } = fakeRun((args) => (args[1] === 'remove' ? fail(128, `${stderr}\n`) : ok()));
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), {
    outcome: 'failed',
    dir,
    reason: 'git_failed',
    step: 'remove',
    code: 128,
    stderr,
  });
  assert.ok(existsSync(path.join(dir, 'keep.txt')), 'folder not deleted by other means');
  assert.deepEqual(calls.map((c) => c.args[1]), ['remove']);
});

test('removeWorktree: prune after remove fails → failed step prune', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  const { run } = fakeRun((args) => (args[1] === 'prune' ? fail(2, 'boom') : ok()));
  assert.deepEqual(await removeWorktree({ forkDir, dir, run }), {
    outcome: 'failed',
    dir,
    reason: 'git_failed',
    step: 'prune',
    code: 2,
    stderr: 'boom',
  });
});

for (const [label, patch, kind] of [
  ['forkDir empty', () => ({ forkDir: '' }), TypeError],
  ['dir empty', () => ({ dir: '' }), TypeError],
  ['dir not a string', () => ({ dir: null }), TypeError],
  ['run not a function', () => ({ run: 1 }), TypeError],
  ['forkDir inside the project', () => ({ forkDir: PROJECT_ROOT }), isPlainError],
  ['dir inside the project', () => ({ dir: path.join(PROJECT_ROOT, 'src', 'tools') }), isPlainError],
  ['dir is .cache (not .cache/work)', () => ({ dir: path.join(PROJECT_ROOT, '.cache') }), isPlainError],
  ['dir in a project folder named ..cache', () => ({ dir: path.join(PROJECT_ROOT, '..cache', 'x') }), isPlainError],
]) {
  test(`removeWorktree: ${label} → throws, git never runs`, async (t) => {
    const s = await setupWorktree(t);
    const { run, calls } = fakeRun();
    await assert.rejects(removeWorktree({ forkDir: s.forkDir, dir: s.dir, run, ...patch() }), kind);
    assert.equal(calls.length, 0);
    assert.ok(existsSync(s.dir));
  });
}

test('removeWorktree: forkDir missing → Error', async (t) => {
  const { root, dir } = await setupWorktree(t);
  const { run, calls } = fakeRun();
  await assert.rejects(removeWorktree({ forkDir: path.join(root, 'gone'), dir, run }), isPlainError);
  assert.equal(calls.length, 0);
});

test('removeWorktree: run resolving to a non-object → Error', async (t) => {
  const { forkDir, dir } = await setupWorktree(t);
  await assert.rejects(removeWorktree({ forkDir, dir, run: async () => null }), Error);
});
