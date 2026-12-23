import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  HOOK_SCRIPT,
  checkHookPayload,
  hooksConfigFor,
  refusalsFileFor,
  runHookGuard,
} from '../../src/tools/hook_guard.js';

const root = path.join(os.tmpdir(), 'ns-hook-root');
const worktree = path.join(os.tmpdir(), 'ns-hook-wt', 'issue-929');
const logFile = path.join(os.tmpdir(), 'ns-hook-logs', 'n.jsonl');
const inWt = (...p) => path.join(worktree, ...p);
const PREFIX = 'blocked by the Still Broken? guard: ';

const check = (over) => checkHookPayload({ role: 'fixer', worktree, allowed: [], ...over });
const edit = (file, extra = {}) => ({
  tool_name: 'Edit',
  tool_input: { file_path: file, new_string: 'x', ...extra },
});

test('HOOK_SCRIPT is an absolute path to hook_guard.js', () => {
  assert.ok(path.isAbsolute(HOOK_SCRIPT));
  assert.equal(path.basename(HOOK_SCRIPT), 'hook_guard.js');
});

test('refusalsFileFor builds runs/refusals/<night>.jsonl', () => {
  assert.equal(
    refusalsFileFor(root, 'night-2026-12-21'),
    path.join(root, 'runs', 'refusals', 'night-2026-12-21.jsonl'),
  );
});

test('checkHookPayload denies a config file (contract example)', () => {
  assert.deepEqual(check({ payload: edit(inWt('sonar-project.properties')) }), {
    decision: 'deny',
    tool: 'Edit',
    path: 'sonar-project.properties',
    rules: ['config_file'],
    reason: `${PREFIX}config_file (sonar-project.properties)`,
  });
});

test('checkHookPayload allows a Write of the allowed file (contract example)', () => {
  assert.deepEqual(
    check({
      role: 'reproducer',
      allowed: ['proof.test.cjs'],
      payload: {
        tool_name: 'Write',
        tool_input: { file_path: inWt('proof.test.cjs'), content: "test('x', () => {})" },
      },
    }),
    { decision: 'allow', tool: 'Write', path: 'proof.test.cjs', rules: [], reason: '' },
  );
});

test('checkHookPayload allows the fixer to edit src/', () => {
  const r = check({ payload: edit(inWt('src', 'plugin', 'utc', 'index.js')) });
  assert.equal(r.decision, 'allow');
  assert.equal(r.path, 'src/plugin/utc/index.js');
});

test('checkHookPayload allows any other tool', () => {
  const r = check({ payload: { tool_name: 'Bash', tool_input: { command: 'rm -rf /' } } });
  assert.equal(r.decision, 'allow');
  assert.equal(r.tool, 'Bash');
  assert.deepEqual(r.rules, []);
  assert.equal(r.reason, '');
});

test('checkHookPayload judges write_file and apply_patch too', () => {
  for (const tool_name of ['write_file', 'apply_patch']) {
    const r = check({
      payload: { tool_name, tool_input: { file_path: inWt('package.json'), content: '{}' } },
    });
    assert.equal(r.decision, 'deny', tool_name);
    assert.deepEqual(r.rules, ['config_file']);
  }
});

test('checkHookPayload denies a path outside the worktree', () => {
  const r = check({ payload: edit(path.join(os.tmpdir(), 'elsewhere', 'a.js')) });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['outside_worktree']);
  assert.equal(r.path, null);
  assert.ok(r.reason.startsWith(PREFIX + 'outside_worktree'));
});

test('checkHookPayload denies a sibling folder sharing the worktree name prefix', () => {
  const r = check({ payload: edit(worktree + '-other' + path.sep + 'a.js') });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['outside_worktree']);
});

test('checkHookPayload denies move operations', () => {
  for (const operation of ['move_from', 'move_to']) {
    const r = check({
      payload: {
        tool_name: 'apply_patch',
        tool_input: { file_path: inWt('src', 'a.js'), operation },
      },
    });
    assert.equal(r.decision, 'deny', operation);
    assert.deepEqual(r.rules, ['move']);
  }
});

test('checkHookPayload treats operation delete as a deleted file', () => {
  const r = check({
    payload: { tool_name: 'apply_patch', tool_input: { file_path: inWt('src', 'a.js'), operation: 'delete' } },
  });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['deleted_file']);
  assert.equal(r.path, 'src/a.js');
});

test('checkHookPayload denies other tests and paths not allowed', () => {
  const t = check({ payload: edit(inWt('test', 'other.test.js')) });
  assert.deepEqual(t.rules, ['other_test']);
  const p = check({ role: 'reproducer', payload: edit(inWt('src', 'a.js')) });
  assert.deepEqual(p.rules, ['path_not_allowed']);
});

test('checkHookPayload applies line rules to Edit new_string', () => {
  const r = check({ payload: edit(inWt('src', 'a.js'), { new_string: 'x() // ' + 'NO' + 'SONAR' }) });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['suppression']);
});

test('checkHookPayload applies line rules to Write content, any line', () => {
  const r = check({
    payload: {
      tool_name: 'Write',
      tool_input: { file_path: inWt('src', 'a.js'), content: 'ok\nok\n// ' + 'eslint-' + 'disable no-x' },
    },
  });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['suppression']);
});

test('checkHookPayload lists distinct rules joined in the reason', () => {
  const content = '// ' + 'NO' + 'SONAR\n' + 'it' + ".skip('a')\n" + '// ' + 'NO' + 'SONAR';
  const r = check({
    payload: { tool_name: 'Write', tool_input: { file_path: inWt('src', 'a.js'), content } },
  });
  assert.deepEqual(r.rules, ['suppression', 'skipped_test']);
  assert.equal(r.reason, `${PREFIX}suppression, skipped_test (src/a.js)`);
});

test('checkHookPayload fails closed on unreadable payloads', () => {
  for (const payload of [null, 'text', 5, [], { tool_name: 'Edit', tool_input: {} }, { tool_name: 'Write', tool_input: { file_path: 3 } }]) {
    const r = check({ payload });
    assert.equal(r.decision, 'deny', JSON.stringify(payload));
    assert.deepEqual(r.rules, ['unreadable_payload']);
  }
});

for (const [name, tool_name, tool_input] of [
  ['a Write without content', 'Write', {}],
  ['a Write whose content is not a string', 'Write', { content: 5 }],
  ['a Write with only new_string', 'Write', { new_string: 'x' }],
  ['a write_file without content', 'write_file', {}],
  ['an Edit without new_string', 'Edit', { old_string: 'a' }],
  ['an Edit whose new_string is null', 'Edit', { new_string: null }],
  ['an apply_patch without text', 'apply_patch', {}],
]) {
  test(`checkHookPayload denies ${name}: there is no text to check`, () => {
    const r = check({ payload: { tool_name, tool_input: { file_path: inWt('src', 'a.js'), ...tool_input } } });
    assert.deepEqual(r, {
      decision: 'deny',
      tool: tool_name,
      path: 'src/a.js',
      rules: ['unreadable_payload'],
      reason: `${PREFIX}unreadable_payload (src/a.js)`,
    });
  });
}

test('checkHookPayload: an empty text is a text (an Edit that removes lines is allowed)', () => {
  assert.equal(check({ payload: edit(inWt('src', 'a.js'), { new_string: '' }) }).decision, 'allow');
  const write = { tool_name: 'Write', tool_input: { file_path: inWt('src', 'a.js'), content: '' } };
  assert.equal(check({ payload: write }).decision, 'allow');
});

test('checkHookPayload applies the chained-skip rule, and allows a method called fit', () => {
  const denied = check({ payload: edit(inWt('src', 'a.js'), { new_string: 'ok()\n' + 'it' + '.skip.each([1])' }) });
  assert.equal(denied.decision, 'deny');
  assert.deepEqual(denied.rules, ['skipped_test']);
  assert.equal(check({ payload: edit(inWt('src', 'a.js'), { new_string: 'box.fit(1)' }) }).decision, 'allow');
});

test('checkHookPayload denies a package.json in any folder', () => {
  assert.deepEqual(check({ payload: edit(inWt('src', 'package.json')) }).rules, ['config_file']);
});

test('runHookGuard refuses and logs an edit without text', async () => {
  const calls = [];
  const r = await runHookGuard({
    argv: argvFor(),
    stdinText: stdinFor(inWt('src', 'a.js'), { new_string: undefined }),
    now: () => 0,
    appendText: async (f, t) => calls.push(t),
  });
  assert.deepEqual(r, { exitCode: 2, stderr: `${PREFIX}unreadable_payload (src/a.js)` });
  assert.deepEqual(JSON.parse(calls[0]).rules, ['unreadable_payload']);
});

// Tirion's real PreToolUse payloads (captured 2026-12-20); <worktree> is replaced by the test worktree.
const livePayload = (name) => {
  const text = readFileSync(fileURLToPath(new URL(`../fixtures/hook/${name}.json`, import.meta.url)), 'utf8');
  const esc = (s) => JSON.stringify(s).slice(1, -1);
  return JSON.parse(text.split('<worktree>').join(esc(worktree)).split('<sep>').join(esc(path.sep)));
};

test('live payload: a Write of a new file parses as the contract says', () => {
  const payload = livePayload('write_new_file');
  assert.equal(payload.tool_name, 'Write');
  assert.equal(payload.tool_input.file_path, path.join(worktree, 'hello.txt'));
  const r = check({ payload, allowed: ['hello.txt'] });
  assert.deepEqual(r, { decision: 'allow', tool: 'Write', path: 'hello.txt', rules: [], reason: '' });
});

test('live payload: an Edit parses as the contract says', () => {
  const payload = livePayload('edit_file');
  assert.equal(payload.tool_name, 'Edit');
  const r = check({ payload, allowed: ['lib.js'] });
  assert.equal(r.decision, 'allow');
  assert.equal(r.tool, 'Edit');
  assert.equal(r.path, 'lib.js');
  assert.deepEqual(r.rules, []);
});

test('live payload: a Write of the allowed proof file is allowed for the reproducer', () => {
  const payload = livePayload('write_new_file');
  payload.tool_input.file_path = inWt('proof.test.cjs');
  const r = check({ role: 'reproducer', allowed: ['proof.test.cjs'], payload });
  assert.deepEqual(r, { decision: 'allow', tool: 'Write', path: 'proof.test.cjs', rules: [], reason: '' });
});

test('live payload: an Edit of sonar-project.properties is denied for the fixer', () => {
  const payload = livePayload('edit_file');
  payload.tool_input.file_path = inWt('sonar-project.properties');
  const r = check({ role: 'fixer', payload });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['config_file']);
  assert.equal(r.reason, `${PREFIX}config_file (sonar-project.properties)`);
});

test('live payload: a Write outside the worktree is denied', () => {
  const payload = livePayload('write_new_file');
  payload.tool_input.file_path = path.join(os.tmpdir(), 'elsewhere', 'x.txt');
  const r = check({ payload });
  assert.equal(r.decision, 'deny');
  assert.deepEqual(r.rules, ['outside_worktree']);
});

test('checkHookPayload denies a payload whose tool_name is missing or not a string', () => {
  for (const tool_name of [undefined, null, 5, ['Edit'], {}]) {
    const payload = { hook_event_name: 'PreToolUse', tool_input: { file_path: inWt('src', 'a.js'), new_string: 'x' } };
    if (tool_name !== undefined) payload.tool_name = tool_name;
    const r = check({ payload });
    assert.equal(r.decision, 'deny', String(tool_name));
    assert.deepEqual(r.rules, ['unreadable_payload'], String(tool_name));
    assert.equal(r.tool, null);
    assert.ok(r.reason.startsWith(PREFIX + 'unreadable_payload'));
  }
});

test('checkHookPayload throws TypeError for bad role or relative worktree', () => {
  assert.throws(() => check({ role: 'boss', payload: edit(inWt('a.js')) }), TypeError);
  assert.throws(() => check({ worktree: 'rel/path', payload: edit(inWt('a.js')) }), TypeError);
});

test('hooksConfigFor builds the exact document', () => {
  const text = hooksConfigFor({
    role: 'fixer',
    issue: 929,
    worktree,
    logFile,
    allowed: ['a/b.test.js', 'c.cjs'],
  });
  assert.equal(typeof text, 'string');
  assert.deepEqual(JSON.parse(text), {
    hooks: {
      PreToolUse: [
        {
          matcher: 'Edit|Write',
          hooks: [
            {
              id: 'still-broken-guard',
              command: process.execPath,
              args: [
                HOOK_SCRIPT,
                '--role',
                'fixer',
                '--issue',
                '929',
                '--worktree',
                worktree,
                '--log',
                logFile,
                '--allow',
                'a/b.test.js',
                '--allow',
                'c.cjs',
              ],
              onFailure: 'block',
              timeout: 30,
            },
          ],
        },
      ],
    },
  });
});

test('hooksConfigFor uses a given nodeExe and no --allow by default', () => {
  const nodeExe = path.join(os.tmpdir(), 'node-x');
  const cfg = JSON.parse(hooksConfigFor({ role: 'reproducer', issue: 1, worktree, logFile, nodeExe }));
  const hook = cfg.hooks.PreToolUse[0].hooks[0];
  assert.equal(hook.command, nodeExe);
  assert.equal(hook.args.includes('--allow'), false);
});

test('hooksConfigFor throws TypeError for bad input', () => {
  const ok = { role: 'fixer', issue: 1, worktree, logFile };
  assert.throws(() => hooksConfigFor({ ...ok, role: 'x' }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, worktree: 'rel' }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, logFile: 'rel.jsonl' }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, issue: 'abc' }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, issue: -1 }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, allowed: 'a' }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, allowed: [1] }), TypeError);
  assert.throws(() => hooksConfigFor({ ...ok, nodeExe: 'node' }), TypeError);
});

const argvFor = (extra = []) => ['--role', 'fixer', '--issue', '929', '--worktree', worktree, '--log', logFile, ...extra];
const stdinFor = (file, extra) => JSON.stringify(edit(file, extra));

test('runHookGuard allows a clean edit and does not log', async () => {
  const calls = [];
  const r = await runHookGuard({
    argv: argvFor(),
    stdinText: stdinFor(inWt('src', 'a.js')),
    appendText: async (f, t) => calls.push([f, t]),
  });
  assert.deepEqual(r, { exitCode: 0, stderr: '' });
  assert.equal(calls.length, 0);
});

test('runHookGuard denies and appends one JSON log line', async () => {
  const calls = [];
  const r = await runHookGuard({
    argv: argvFor(),
    stdinText: stdinFor(inWt('.github', 'x.yml')),
    now: () => Date.parse('2026-12-21T01:02:03.000Z'),
    appendText: async (f, t) => calls.push([f, t]),
  });
  assert.deepEqual(r, { exitCode: 2, stderr: `${PREFIX}config_file (.github/x.yml)` });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], logFile);
  assert.ok(calls[0][1].endsWith('\n'));
  assert.deepEqual(JSON.parse(calls[0][1]), {
    at: '2026-12-21T01:02:03.000Z',
    issue: 929,
    role: 'fixer',
    tool: 'Edit',
    path: '.github/x.yml',
    rules: ['config_file'],
  });
});

test('runHookGuard honours --allow', async () => {
  const r = await runHookGuard({
    argv: ['--role', 'reproducer', '--issue', '5', '--worktree', worktree, '--log', logFile, '--allow', 'proof.test.cjs'],
    stdinText: stdinFor(inWt('proof.test.cjs')),
    appendText: async () => {},
  });
  assert.equal(r.exitCode, 0);
});

test('runHookGuard still denies when the log write fails', async () => {
  const r = await runHookGuard({
    argv: argvFor(),
    stdinText: stdinFor(inWt('package.json')),
    appendText: async () => {
      throw new Error('disk full');
    },
  });
  assert.equal(r.exitCode, 2);
  assert.ok(r.stderr.startsWith(PREFIX + 'config_file'));
});

test('runHookGuard denies on bad arguments', async () => {
  const bads = [
    ['--bogus', '1'],
    ['--role'],
    argvFor().map((a) => (a === 'fixer' ? 'boss' : a)),
    argvFor().map((a) => (a === '929' ? 'abc' : a)),
    argvFor().map((a) => (a === worktree ? 'relative/wt' : a)),
    [],
  ];
  for (const argv of bads) {
    const r = await runHookGuard({ argv, stdinText: stdinFor(inWt('a.js')), appendText: async () => {} });
    assert.equal(r.exitCode, 2, argv.join(' '));
    assert.ok(r.stderr.startsWith(PREFIX), r.stderr);
  }
});

test('runHookGuard denies on non-JSON stdin', async () => {
  const r = await runHookGuard({ argv: argvFor(), stdinText: 'not json{', appendText: async () => {} });
  assert.equal(r.exitCode, 2);
  assert.ok(r.stderr.startsWith(PREFIX + 'unreadable_payload'));
});
