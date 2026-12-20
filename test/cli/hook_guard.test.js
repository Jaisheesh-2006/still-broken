import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../src/cli/hook_guard.js', import.meta.url));
const PREFIX = 'blocked by the Still Broken? guard: ';

function run(args, stdin) {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [script, ...args], { timeout: 30000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ns-hookcli-'));
  const worktree = path.join(dir, 'wt');
  const log = path.join(dir, 'logs', 'n.jsonl');
  const args = ['--role', 'fixer', '--issue', '929', '--worktree', worktree, '--log', log];
  return { dir, worktree, log, args };
}

const payload = (file) => JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file, new_string: 'a' } });

test('entry script exits 0 for an allowed edit and writes no log', async () => {
  const { dir, worktree, log, args } = await setup();
  try {
    const r = await run(args, payload(path.join(worktree, 'src', 'a.js')));
    assert.equal(r.code, 0);
    assert.equal(r.stderr, '');
    await assert.rejects(fs.access(log));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script exits 2, prints the reason and logs a denied edit', async () => {
  const { dir, worktree, log, args } = await setup();
  try {
    const r = await run(args, payload(path.join(worktree, '.github', 'x.yml')));
    assert.equal(r.code, 2);
    assert.equal(r.stderr, `${PREFIX}config_file (.github/x.yml)\n`);
    const lines = (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean);
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.equal(entry.issue, 929);
    assert.equal(entry.role, 'fixer');
    assert.equal(entry.tool, 'Edit');
    assert.equal(entry.path, '.github/x.yml');
    assert.deepEqual(entry.rules, ['config_file']);
    assert.equal(Number.isNaN(Date.parse(entry.at)), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script appends a second line for a second denial', async () => {
  const { dir, worktree, log, args } = await setup();
  try {
    await run(args, payload(path.join(worktree, 'package.json')));
    await run(args, payload(path.join(worktree, 'package.json')));
    const lines = (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean);
    assert.equal(lines.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script honours --allow', async () => {
  const { dir, worktree, args } = await setup();
  try {
    const a = ['--role', 'reproducer', ...args.slice(2), '--allow', 'proof.test.cjs'];
    const r = await run(a, payload(path.join(worktree, 'proof.test.cjs')));
    assert.equal(r.code, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script denies on bad arguments', async () => {
  const r = await run(['--bogus'], '{}');
  assert.equal(r.code, 2);
  assert.ok(r.stderr.startsWith(PREFIX));
  assert.ok(r.stderr.endsWith('\n'));
});

test('entry script denies on non-JSON stdin', async () => {
  const { dir, args } = await setup();
  try {
    const r = await run(args, 'not json');
    assert.equal(r.code, 2);
    assert.ok(r.stderr.startsWith(PREFIX + 'unreadable_payload'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script with stdin closed at once counts it as empty text and denies', async () => {
  const { dir, args } = await setup();
  try {
    const r = await run(args, '');
    assert.equal(r.code, 2);
    assert.ok(r.stderr.startsWith(PREFIX));
    assert.ok(r.stderr.endsWith('\n'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script with no stdin at all (ignored) counts it as empty text and denies', async () => {
  const { dir, args } = await setup();
  try {
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('close', (code) => resolve({ code, stderr }));
    });
    assert.equal(r.code, 2);
    assert.ok(r.stderr.startsWith(PREFIX));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script with an unreadable stdin (a write-only file) counts it as empty text and denies', async () => {
  const { dir, args } = await setup();
  try {
    await fs.mkdir(dir, { recursive: true });
    const handle = await fs.open(path.join(dir, 'wo.txt'), 'w');
    try {
      const r = await new Promise((resolve) => {
        const child = spawn(process.execPath, [script, ...args], { stdio: [handle.fd, 'pipe', 'pipe'] });
        let stderr = '';
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('close', (code) => resolve({ code, stderr }));
      });
      assert.equal(r.code, 2);
      assert.ok(r.stderr.startsWith(PREFIX));
    } finally {
      await handle.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('entry script allows a non-file tool with empty stderr and stdout', async () => {
  const { dir, args } = await setup();
  try {
    const r = await run(args, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }));
    assert.equal(r.code, 0);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, '');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
