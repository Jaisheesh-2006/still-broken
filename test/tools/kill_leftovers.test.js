import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { killLeftovers } from '../../src/tools/kill_leftovers.js';
import { minimalEnv } from '../../src/tools/worktree.js';

const fixture = (name) => readFileSync(new URL(`../fixtures/kill_leftovers/${name}`, import.meta.url), 'utf8');

const SELF = 3000;
const LISTING_PREFIX = ['-NoProfile', '-NonInteractive', '-Command'];

/**
 * A fake process runner. Never spawns anything.
 * listing: stdout for the process listing (or a function returning a result / throwing).
 * kill: (pid) => { code, stdout, stderr } for taskkill.
 */
function fakeRun({ listing = '', listingCode = 0, kill = () => ({ code: 0, stdout: 'SUCCESS', stderr: '' }), pwsh, powershell } = {}) {
  const calls = [];
  const listResult = () => ({ code: listingCode, stdout: listing, stderr: listingCode === 0 ? '' : 'boom' });
  const run = async (file, args, options) => {
    calls.push({ file, args, options });
    if (file === 'pwsh') return pwsh ? pwsh() : listResult();
    if (file === 'powershell.exe') return powershell ? powershell() : listResult();
    if (file === 'taskkill') return kill(Number(args[1]));
    throw new Error(`unexpected file ${file}`);
  };
  return { run, calls };
}

const taskkills = (calls) => calls.filter((c) => c.file === 'taskkill');

function assertListingCall(call, file) {
  assert.equal(call.file, file);
  assert.equal(call.args.length, 4);
  assert.deepEqual(call.args.slice(0, 3), LISTING_PREFIX);
  assert.equal(typeof call.args[3], 'string');
  assert.ok(call.args[3].length > 0);
  assert.deepEqual(call.options.env, minimalEnv(process.env));
}

function assertInvariant(result) {
  assert.equal(result.found.length, result.killed.length + result.failed.length);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
}

const errorWithCode = (code) => Object.assign(new Error(`spawn failed ${code}`), { code });

test('empty listing → nothing found, no taskkill', async () => {
  const { run, calls } = fakeRun({ listing: '' });
  const result = await killLeftovers({ run, selfPid: SELF });
  assert.deepEqual(result, { found: [], killed: [], failed: [] });
  assert.equal(calls.length, 1);
  assertListingCall(calls[0], 'pwsh');
});

test('whitespace-only listing → no processes', async () => {
  const { run, calls } = fakeRun({ listing: '  \r\n' });
  assert.deepEqual(await killLeftovers({ run, selfPid: SELF }), { found: [], killed: [], failed: [] });
  assert.equal(taskkills(calls).length, 0);
});

test('a single object (not an array) is one process; contract example', async () => {
  const { run, calls } = fakeRun({ listing: fixture('single.json') });
  const result = await killLeftovers({ run, selfPid: SELF });
  assert.deepEqual(result, {
    found: [{ pid: 4242, commandLine: 'tirion.exe --session-id issue-929-sceptic ...' }],
    killed: [4242],
    failed: [],
  });
  const kills = taskkills(calls);
  assert.equal(kills.length, 1);
  assert.deepEqual(kills[0].args, ['/PID', '4242', '/T', '/F']);
  assert.deepEqual(kills[0].options.env, minimalEnv(process.env));
  assertInvariant(result);
});

test('mixed listing: only night tirion processes with the pattern match, in listing order', async () => {
  const { run, calls } = fakeRun({ listing: fixture('mixed.json') });
  const result = await killLeftovers({ run, selfPid: SELF });
  assert.deepEqual(result.found, [
    { pid: 4242, commandLine: 'tirion.exe --session-id issue-929-sceptic --access workspace --prompt-permission-mode fail-on-ask' },
    { pid: 8008, commandLine: 'TIRION.EXE --session-id issue-31-fixer' },
    { pid: 9009, commandLine: '"C:\\Program Files\\Tirion\\tirion.exe" --session-id issue-77-reporter' },
    { pid: 9010, commandLine: 'tirion --session-id issue-78-reporter' },
  ]);
  assert.deepEqual(result.killed, [4242, 8008, 9009, 9010]);
  assert.deepEqual(result.failed, []);
  const killedPids = taskkills(calls).map((c) => c.args[1]);
  assert.deepEqual(killedPids, ['4242', '8008', '9009', '9010']);
  // the user's interactive tirion (1001), a non-tirion with the pattern (5005), null CommandLine (6006),
  // a missing ProcessId, a string ProcessId (7007) and a case mismatch (9011) are all left alone
  for (const pid of ['1001', '5005', '6006', '7007', '9011']) assert.ok(!killedPids.includes(pid), pid);
  assertInvariant(result);
});

test("the user's own interactive tirion.exe is never killed", async () => {
  const listing = JSON.stringify([
    { ProcessId: 1001, ParentProcessId: 4, Name: 'tirion.exe', CommandLine: 'tirion.exe' },
    { ProcessId: 1002, ParentProcessId: 4, Name: 'tirion.exe', CommandLine: 'tirion.exe --session-id my-chat' },
  ]);
  const { run, calls } = fakeRun({ listing });
  assert.deepEqual(await killLeftovers({ run, selfPid: SELF }), { found: [], killed: [], failed: [] });
  assert.equal(taskkills(calls).length, 0);
});

test('a custom pattern narrows the match', async () => {
  const { run, calls } = fakeRun({ listing: fixture('mixed.json') });
  const result = await killLeftovers({ run, selfPid: SELF, pattern: '--session-id issue-929' });
  assert.deepEqual(result.killed, [4242]);
  assert.deepEqual(taskkills(calls).map((c) => c.args), [['/PID', '4242', '/T', '/F']]);
});

test('selfPid and all its ancestors are never killed (cycle-safe)', async () => {
  const cl = (n) => `tirion.exe --session-id issue-${n}-fixer`;
  const listing = JSON.stringify([
    { ProcessId: 80, ParentProcessId: 100, Name: 'tirion.exe', CommandLine: cl(80) }, // cycle back to self
    { ProcessId: 90, ParentProcessId: 80, Name: 'tirion.exe', CommandLine: cl(90) },
    { ProcessId: 100, ParentProcessId: 90, Name: 'tirion.exe', CommandLine: cl(100) },
    { ProcessId: 200, ParentProcessId: 90, Name: 'tirion.exe', CommandLine: cl(200) }, // sibling
    { ProcessId: 300, ParentProcessId: 100, Name: 'tirion.exe', CommandLine: cl(300) }, // child of self
  ]);
  const { run, calls } = fakeRun({ listing });
  const result = await killLeftovers({ run, selfPid: 100 });
  assert.deepEqual(result.found.map((f) => f.pid), [200, 300]);
  assert.deepEqual(result.killed, [200, 300]);
  const killed = taskkills(calls).map((c) => c.args[1]);
  for (const pid of ['80', '90', '100']) assert.ok(!killed.includes(pid), pid);
});

test('selfPid defaults to process.pid', async () => {
  const listing = JSON.stringify([
    { ProcessId: process.pid, ParentProcessId: 1, Name: 'tirion.exe', CommandLine: 'tirion.exe --session-id issue-5-x' },
    { ProcessId: process.pid + 1, ParentProcessId: 1, Name: 'tirion.exe', CommandLine: 'tirion.exe --session-id issue-6-x' },
  ]);
  const { run, calls } = fakeRun({ listing });
  const result = await killLeftovers({ run });
  assert.deepEqual(result.killed, [process.pid + 1]);
  assert.deepEqual(taskkills(calls).map((c) => c.args[1]), [String(process.pid + 1)]);
});

test('taskkill outcomes: exit 0, exit 128, "not found", "no running instance" → killed; others → failed', async () => {
  const procs = [11, 12, 13, 14, 15, 16, 17].map((pid) => ({
    ProcessId: pid,
    ParentProcessId: 3000,
    Name: 'tirion.exe',
    CommandLine: `tirion.exe --session-id issue-${pid}-x`,
  }));
  const results = {
    11: { code: 0, stdout: 'SUCCESS: The process with PID 11 has been terminated.', stderr: '' },
    12: { code: 128, stdout: '', stderr: '' },
    13: { code: 1, stdout: '', stderr: 'ERROR: The process "13" not found.\r\n' },
    14: { code: 1, stdout: '', stderr: 'ERROR: There is no running instance of the task.' },
    15: { code: 1, stdout: '', stderr: '  ERROR: Access is denied.\r\n' },
    16: { code: 1, stdout: ' something odd \n', stderr: '' },
    17: { code: 5, stdout: '', stderr: '' },
  };
  const { run } = fakeRun({ listing: JSON.stringify(procs), kill: (pid) => results[pid] });
  const result = await killLeftovers({ run, selfPid: SELF });
  assert.deepEqual(result.found.map((f) => f.pid), [11, 12, 13, 14, 15, 16, 17]);
  assert.deepEqual(result.killed, [11, 12, 13, 14]);
  assert.deepEqual(result.failed, [
    { pid: 15, reason: 'ERROR: Access is denied.' },
    { pid: 16, reason: 'something odd' },
    { pid: 17, reason: 'exit 5' },
  ]);
  assertInvariant(result);
});

for (const code of ['ENOENT', 'EACCES']) {
  test(`pwsh rejecting with ${code} falls back to powershell.exe with the same arguments`, async () => {
    const { run, calls } = fakeRun({
      listing: fixture('single.json'),
      pwsh: () => {
        throw errorWithCode(code);
      },
    });
    const result = await killLeftovers({ run, selfPid: SELF });
    assert.deepEqual(result.killed, [4242]);
    assertListingCall(calls[0], 'pwsh');
    assertListingCall(calls[1], 'powershell.exe');
    assert.deepEqual(calls[1].args, calls[0].args);
    assert.equal(calls.filter((c) => c.file === 'powershell.exe').length, 1);
  });
}

test('pwsh rejecting with another error is passed through, no fallback', async () => {
  const boom = errorWithCode('EPERM');
  const { run, calls } = fakeRun({
    pwsh: () => {
      throw boom;
    },
  });
  await assert.rejects(killLeftovers({ run, selfPid: SELF }), (err) => err === boom);
  assert.equal(calls.length, 1);
});

test('the powershell.exe fallback rejecting is passed through', async () => {
  const second = errorWithCode('ENOENT');
  const { run, calls } = fakeRun({
    pwsh: () => {
      throw errorWithCode('ENOENT');
    },
    powershell: () => {
      throw second;
    },
  });
  await assert.rejects(killLeftovers({ run, selfPid: SELF }), (err) => err === second);
  assert.equal(taskkills(calls).length, 0);
});

test('listing exiting non-zero rejects', async () => {
  const { run, calls } = fakeRun({ listing: fixture('single.json'), listingCode: 1 });
  await assert.rejects(killLeftovers({ run, selfPid: SELF }), Error);
  assert.equal(taskkills(calls).length, 0);
});

test('listing that is not JSON rejects', async () => {
  const { run } = fakeRun({ listing: 'Get-CimInstance : Access denied' });
  await assert.rejects(killLeftovers({ run, selfPid: SELF }), Error);
});

for (const bad of [null, undefined, 'text', 42]) {
  test(`run resolving to a non-object (${String(bad)}) for the listing rejects`, async () => {
    const run = async () => bad;
    await assert.rejects(killLeftovers({ run, selfPid: SELF }), Error);
  });
}

test('run resolving to a non-object for taskkill rejects', async () => {
  const { run } = fakeRun({ listing: fixture('single.json'), kill: () => null });
  await assert.rejects(killLeftovers({ run, selfPid: SELF }), Error);
});

for (const pattern of ['', 5, null, '--session-id', 'ISSUE-only-upper']) {
  test(`pattern ${JSON.stringify(pattern)} → TypeError, nothing run`, async () => {
    const { run, calls } = fakeRun();
    await assert.rejects(killLeftovers({ run, selfPid: SELF, pattern }), TypeError);
    assert.equal(calls.length, 0);
  });
}

for (const selfPid of [0, -1, 1.5, '100', Number.NaN]) {
  test(`selfPid ${String(selfPid)} → TypeError, nothing run`, async () => {
    const { run, calls } = fakeRun();
    await assert.rejects(killLeftovers({ run, selfPid }), TypeError);
    assert.equal(calls.length, 0);
  });
}

for (const run of ['pwsh', 42, {}]) {
  test(`run ${JSON.stringify(run)} → TypeError`, async () => {
    await assert.rejects(killLeftovers({ run, selfPid: SELF }), TypeError);
  });
}
