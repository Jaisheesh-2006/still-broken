// Black-box tests of src/tools/bisect_commit.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  BISECT_SCRIPT, CAP_MARKERS, COMMIT_OUTCOMES, bisectCommit, bisectProgressFile, runBisectStep, testCommit,
} from '../../src/tools/bisect_commit.js';
import { BUILD_VERSION } from '../../src/tools/build_dayjs.js';
import { defaultRun, prepareWorktree, removeWorktree } from '../../src/tools/worktree.js';
import { PROOF, makeRepo, savedIn, shaOf, tempDir, writeFakeBabel, writeFiles } from '../fixtures/bisect/fakes.js';

const NOW = Date.UTC(2026, 11, 21, 6, 0, 0);
const SHA = shaOf(1);

// ---------------------------------------------------------------------------
// constants and bisectProgressFile
// ---------------------------------------------------------------------------

test('constants', () => {
  assert.deepEqual([...COMMIT_OUTCOMES], ['broken', 'fixed', 'untestable']);
  assert.ok(Object.isFrozen(COMMIT_OUTCOMES) && Object.isFrozen(CAP_MARKERS));
  assert.deepEqual({ ...CAP_MARKERS }, { steps: 'bisect_step: step cap reached', time: 'bisect_step: time cap reached' });
  assert.ok(path.isAbsolute(BISECT_SCRIPT) && existsSync(BISECT_SCRIPT));
  assert.equal(path.basename(BISECT_SCRIPT), 'bisect_step.js');
});

test('bisectProgressFile: the contract example; another proof or zone gives another file', () => {
  const file = (proof, tz) => bisectProgressFile('C:\\c', 1272, proof, tz);
  assert.equal(file('x', 'America/New_York'), path.join('C:\\c', 'bisect', 'issue-1272-2d711642b726-America_New_York.json'));
  assert.equal(path.basename(file('x', 'Etc/GMT-5')), 'issue-1272-2d711642b726-Etc_GMT-5.json');
  assert.equal(path.basename(file('x', 'Etc/GMT+5')), 'issue-1272-2d711642b726-Etc_GMT_5.json');
  assert.notEqual(file('y', 'UTC'), file('x', 'UTC'));
});

// ---------------------------------------------------------------------------
// testCommit
// ---------------------------------------------------------------------------

async function commitEnv(t, { built = { outcome: 'built', reason: null }, ran = { outcome: 'passed', reason: 'all_passed' } } = {}) {
  const root = await tempDir(t);
  const calls = { build: [], repro: [] };
  const input = {
    worktree: path.join(root, 'work tree'), sha: SHA, proofFile: path.join(root, 'proof.test.cjs'), tz: 'America/New_York',
    cacheDir: path.join(root, 'cache'), forkDir: path.join(root, 'fork'), progressFile: path.join(root, 'cache', 'bisect', 'progress.json'),
    build: async (i) => { calls.build.push(i); return { dir: path.join(i.cacheDir, 'builds', i.sha), ...built }; },
    repro: async (i) => { calls.repro.push(i); return ran; },
  };
  return { root, input, calls };
}

for (const [run, outcome] of [
  [{ outcome: 'failed_assertion', reason: 'assertion_failed' }, 'broken'],
  [{ outcome: 'passed', reason: 'all_passed' }, 'fixed'],
  [{ outcome: 'crashed', reason: 'load_error' }, 'untestable'],
]) {
  test(`testCommit: a ${run.outcome} proof makes the commit ${outcome}, saved`, async (t) => {
    const env = await commitEnv(t, { ran: run });
    assert.deepEqual(await testCommit(env.input), { outcome, detail: `${run.outcome}:${run.reason}`, saved: false });
    assert.deepEqual(await savedIn(env.input.progressFile), { [SHA]: outcome });
    assert.deepEqual(readdirSync(path.dirname(env.input.progressFile)), ['progress.json'], 'no temp file left');
  });
}

test('testCommit: the build and the proof run get the commit, its folder, BUILD_VERSION and the zone', async (t) => {
  const env = await commitEnv(t);
  await testCommit(env.input);
  const [build] = env.calls.build;
  assert.deepEqual([build.sourceDir, build.sha, build.cacheDir, build.forkDir], [env.input.worktree, SHA, env.input.cacheDir, env.input.forkDir]);
  const [repro] = env.calls.repro;
  assert.equal(repro.testFile, env.input.proofFile);
  assert.equal(repro.versionDir, path.join(env.input.cacheDir, 'builds', SHA));
  assert.equal(repro.expectedVersion, BUILD_VERSION);
  assert.equal(repro.tz, 'America/New_York');
});

test('testCommit: a cached build is used; a failed one is untestable with its reason, and nothing runs', async (t) => {
  const cached = await commitEnv(t, { built: { outcome: 'cached', reason: null } });
  assert.equal((await testCommit(cached.input)).outcome, 'fixed');
  const failed = await commitEnv(t, { built: { outcome: 'failed', reason: 'no_source' } });
  assert.deepEqual(await testCommit(failed.input), { outcome: 'untestable', detail: 'no_source', saved: false });
  assert.equal(failed.calls.repro.length, 0);
  assert.deepEqual(await savedIn(failed.input.progressFile), { [SHA]: 'untestable' });
});

for (const outcome of COMMIT_OUTCOMES) {
  test(`testCommit: a saved '${outcome}' is answered without a build; other commits are added beside it`, async (t) => {
    const env = await commitEnv(t);
    writeFiles(env.root, { 'cache/bisect/progress.json': JSON.stringify({ saved: { [SHA]: outcome } }) });
    assert.deepEqual(await testCommit(env.input), { outcome, detail: 'saved', saved: true });
    assert.equal(env.calls.build.length + env.calls.repro.length, 0);
    await testCommit({ ...env.input, sha: shaOf(2) });
    assert.deepEqual(await savedIn(env.input.progressFile), { [SHA]: outcome, [shaOf(2)]: 'fixed' });
  });
}

// ---------------------------------------------------------------------------
// runBisectStep
// ---------------------------------------------------------------------------

async function stepEnv(t, { outcome = 'broken', saved = {}, max = 5, deadline = NOW + 1000, head = { code: 0, stdout: `${SHA}\n`, stderr: '' } } = {}) {
  const root = await tempDir(t);
  const flags = {
    '--fork': path.join(root, 'fork'), '--proof': path.join(root, 'proof.test.cjs'), '--tz': 'Asia/Tokyo', '--cache': path.join(root, 'cache'),
    '--progress': path.join(root, 'progress.json'), '--max-commits': String(max), '--deadline': String(deadline),
  };
  if (Object.keys(saved).length) writeFiles(root, { 'progress.json': JSON.stringify({ saved }) });
  const prints = [];
  const tested = [];
  const git = [];
  const input = {
    argv: Object.entries(flags).flat(), cwd: path.join(root, 'work tree'), now: () => NOW, print: (line) => prints.push(line),
    run: async (file, args, options) => { git.push({ file, args, options }); return head; },
    test: async (i) => { tested.push(i); return { outcome, detail: 'the detail', saved: false }; },
  };
  return { root, flags, input, prints, tested, git };
}

for (const [outcome, exitCode] of [['broken', 0], ['fixed', 1], ['untestable', 125]]) {
  test(`runBisectStep: ${outcome} is exit code ${exitCode}, and the commit is printed`, async (t) => {
    const env = await stepEnv(t, { outcome });
    assert.deepEqual(await runBisectStep(env.input), { exitCode });
    assert.ok(env.prints.includes(`bisect_step: ${SHA.slice(0, 10)} ${outcome} the detail`), env.prints.join('\n'));
  });

  test(`runBisectStep: a saved ${outcome} is still answered with ${exitCode} after both caps`, async (t) => {
    const env = await stepEnv(t, { saved: { [SHA]: outcome, [shaOf(2)]: 'fixed' }, max: 2, deadline: NOW - 1 });
    delete env.input.test; // the real testCommit: a saved outcome needs no build
    assert.deepEqual(await runBisectStep(env.input), { exitCode });
    assert.ok(!env.prints.some((line) => Object.values(CAP_MARKERS).includes(line)), env.prints.join('\n'));
    assert.ok(!existsSync(path.join(env.root, 'cache')), 'nothing was built');
  });
}

test('runBisectStep: the arguments reach the test, in any order; HEAD is read in the current folder', async (t) => {
  const env = await stepEnv(t);
  env.input.argv = Object.entries(env.flags).reverse().flat();
  assert.equal((await runBisectStep(env.input)).exitCode, 0);
  const [i] = env.tested;
  assert.deepEqual(
    { worktree: i.worktree, sha: i.sha, proofFile: i.proofFile, tz: i.tz, cacheDir: i.cacheDir, forkDir: i.forkDir, progressFile: i.progressFile },
    {
      worktree: env.input.cwd, sha: SHA, proofFile: env.flags['--proof'], tz: 'Asia/Tokyo', cacheDir: env.flags['--cache'],
      forkDir: env.flags['--fork'], progressFile: env.flags['--progress'],
    },
  );
  assert.equal(env.git[0].options.cwd, env.input.cwd);
});

test('runBisectStep: bad arguments stop the bisect', async (t) => {
  const env = await stepEnv(t);
  const good = env.input.argv;
  const replaced = (flag, value) => Object.entries({ ...env.flags, [flag]: value }).flat();
  const cases = [
    ...Object.keys(env.flags).map((flag) => good.filter((_, i) => i !== good.indexOf(flag) && i !== good.indexOf(flag) + 1)),
    [], good.slice(0, -1), replaced('--max-commits', 'many'), replaced('--max-commits', '0'), replaced('--deadline', 'soon'),
  ];
  for (const argv of cases) {
    env.prints.length = 0;
    assert.deepEqual(await runBisectStep({ ...env.input, argv }), { exitCode: 255 }, argv.join(' '));
    assert.ok(env.prints.includes('bisect_step: bad arguments'), argv.join(' '));
  }
  assert.equal(env.tested.length, 0);
});

test('runBisectStep: a HEAD that cannot be read stops the bisect', async (t) => {
  const env = await stepEnv(t, { head: { code: 128, stdout: '', stderr: 'fatal' } });
  assert.deepEqual(await runBisectStep(env.input), { exitCode: 255 });
  assert.ok(env.prints.includes('bisect_step: no HEAD'));
  assert.equal(env.tested.length, 0);
});

test('runBisectStep: a new commit is not tested past the deadline or at the step cap', async (t) => {
  const late = await stepEnv(t, { deadline: NOW - 1 });
  assert.deepEqual(await runBisectStep(late.input), { exitCode: 255 });
  assert.ok(late.prints.includes(CAP_MARKERS.time));
  const saved = { [shaOf(2)]: 'broken', [shaOf(3)]: 'untestable' };
  const full = await stepEnv(t, { saved, max: 2 });
  assert.deepEqual(await runBisectStep(full.input), { exitCode: 255 });
  assert.ok(full.prints.includes(CAP_MARKERS.steps));
  assert.equal(late.tested.length + full.tested.length, 0);
  const room = await stepEnv(t, { saved, max: 3 });
  assert.deepEqual(await runBisectStep(room.input), { exitCode: 0 });
});

// ---------------------------------------------------------------------------
// bisectCommit over a git in memory
// ---------------------------------------------------------------------------

async function bisectEnv(t, scenario = {}, extra = {}) {
  const root = await tempDir(t);
  writeFiles(root, { 'proof.test.cjs': PROOF });
  const repo = makeRepo(scenario);
  const input = {
    issue: 1272, worktree: path.join(root, 'work tree'), forkDir: path.join(root, 'fork'), cacheDir: path.join(root, 'cache'),
    proofFile: path.join(root, 'proof.test.cjs'), tz: 'America/New_York', lastBad: '1.10.4', firstGood: '1.10.5',
    now: () => NOW, run: repo.run, test: repo.test, ...extra,
  };
  return { root, repo, input, progress: bisectProgressFile(input.cacheDir, 1272, PROOF, input.tz) };
}

const versionLevel = (reason, tested) => ({ outcome: 'version_level', commit: null, reason, tested, summary: `version_level ${reason}` });

test('bisectCommit: finds the first fixed commit wherever it is in the range', async (t) => {
  for (let fixedAt = 1; fixedAt < 9; fixedAt += 1) {
    const env = await bisectEnv(t, { fixedAt });
    const result = await bisectCommit(env.input);
    const tested = Object.keys(await savedIn(env.progress)).length;
    assert.deepEqual(result, {
      outcome: 'found', commit: shaOf(fixedAt), reason: null, tested, summary: `found ${shaOf(fixedAt).slice(0, 10)} (${tested} commits tested)`,
    });
    assert.equal(new Set(env.repo.builds).size, env.repo.builds.length, 'no commit is built twice');
  }
});

test("bisectCommit: git's quoted wording of the final sentence (Git 2.56) still gives found", async (t) => {
  const env = await bisectEnv(t, { quotedTerm: true });
  let output = '';
  const run = async (file, args, options) => {
    const result = await env.repo.run(file, args, options);
    if (args[1] === 'run') output = result.stdout;
    return result;
  };
  const result = await bisectCommit({ ...env.input, run });
  assert.ok(output.includes(`${shaOf(5)} is the first 'fixed' commit`), output);
  assert.equal(result.outcome, 'found', JSON.stringify(result));
  assert.equal(result.commit, shaOf(5));
  assert.equal(env.repo.log.at(-1), 'bisect reset');
});

test('bisectCommit: exit code 0 without a ref to a commit saved as fixed is bisect_failed:0, and the bisect is reset (Order, step 5)', async (t) => {
  // The bisect tests 4, 6 and 5 between the ends 0 and 8, so commit 4 is saved as 'broken' and commit 7 is not saved.
  for (const [name, answer] of [
    ['the ref is missing', { code: 128, stdout: '', stderr: 'fatal: Needed a single revision' }],
    ['its commit was saved as broken', { code: 0, stdout: `${shaOf(4)}\n`, stderr: '' }],
    ['its commit was never tested', { code: 0, stdout: `${shaOf(7)}\n`, stderr: '' }],
    ['not a full SHA', { code: 0, stdout: `${shaOf(5).slice(0, 10)}\n`, stderr: '' }],
  ]) {
    const env = await bisectEnv(t);
    let bisectingWhenRead = null;
    const run = async (file, args, options) => {
      if (args.at(-1) !== 'refs/bisect/fixed') return env.repo.run(file, args, options);
      bisectingWhenRead = env.repo.state.bisecting;
      return answer;
    };
    const result = await bisectCommit({ ...env.input, run });
    const saved = await savedIn(env.progress);
    assert.equal(saved[shaOf(4)], 'broken');
    assert.equal(saved[shaOf(7)], undefined);
    assert.deepEqual(result, versionLevel('bisect_failed:0', Object.keys(saved).length), name);
    assert.equal(bisectingWhenRead, true, `${name}: the ref is read before the last reset`);
    assert.equal(env.repo.log.at(-1), 'bisect reset', name);
    assert.equal(env.repo.state.bisecting, false, name);
  }
});

test('bisectCommit: a leftover bisect is reset after both ends are tested, just before the new one starts (Order, step 4)', async (t) => {
  const env = await bisectEnv(t);
  await bisectCommit(env.input);
  const { log } = env.repo;
  assert.deepEqual(log.slice(0, log.indexOf('bisect run') + 1), [
    'merge-base', 'checkout 0', 'test 0', 'checkout 8', 'test 8', 'bisect reset', 'bisect start', 'bisect run',
  ]);
});

test('bisectCommit: ancestry, then both ends, then the bisect between two resets, all in the worktree', async (t) => {
  const env = await bisectEnv(t);
  await bisectCommit(env.input);
  const { log, calls } = env.repo;
  assert.deepEqual(log.filter((l) => l !== 'bisect reset').slice(0, 7), [
    'merge-base', 'checkout 0', 'test 0', 'checkout 8', 'test 8', 'bisect start', 'bisect run',
  ]);
  assert.ok(log.indexOf('bisect reset') < log.indexOf('bisect start'));
  assert.equal(log.at(-1), 'bisect reset');
  assert.ok(calls.every((c) => c.file === 'git' && c.options.cwd === env.input.worktree));
  const argsOf = (name) => calls.filter((c) => c.args[0] === name).map((c) => c.args);
  assert.deepEqual(argsOf('rev-parse').slice(0, 2), [['rev-parse', '--verify', 'v1.10.4^{commit}'], ['rev-parse', '--verify', 'v1.10.5^{commit}']]);
  assert.deepEqual(argsOf('merge-base'), [['merge-base', '--is-ancestor', shaOf(0), shaOf(8)]]);
  assert.deepEqual(argsOf('checkout')[0], ['checkout', '--detach', '--force', shaOf(0)]);
  assert.deepEqual(argsOf('bisect').find((a) => a[1] === 'start'), ['bisect', 'start', '--term-old=broken', '--term-new=fixed', shaOf(8), shaOf(0)]);
});

test('bisectCommit: bisect run starts the script with node and every argument; the caps have defaults', async (t) => {
  const flagsOf = (env) => {
    const args = env.repo.calls.find((c) => c.args[1] === 'run').args;
    return { start: args.slice(2, 4), flags: Object.fromEntries(args.slice(4).flatMap((a, i, all) => (i % 2 ? [] : [[a, all[i + 1]]]))) };
  };
  const env = await bisectEnv(t);
  await bisectCommit(env.input);
  const byDefault = flagsOf(env);
  assert.deepEqual(byDefault.start, [process.execPath, BISECT_SCRIPT]);
  assert.deepEqual(byDefault.flags, {
    '--fork': env.input.forkDir, '--proof': env.input.proofFile, '--tz': 'America/New_York', '--cache': env.input.cacheDir,
    '--progress': env.progress, '--max-commits': '20', '--deadline': String(NOW + 1200000),
  });
  const nodeExe = path.join(env.root, 'other node.exe');
  const given = await bisectEnv(t, {}, { maxCommits: 12, timeoutMs: 5000, nodeExe });
  await bisectCommit(given.input);
  assert.deepEqual(flagsOf(given).start, [nodeExe, BISECT_SCRIPT]);
  assert.equal(flagsOf(given).flags['--max-commits'], '12');
  assert.equal(flagsOf(given).flags['--deadline'], String(NOW + 5000));
});

for (const [name, scenario, reason] of [
  ['no tag for the last failing version', { tags: { 'v1.10.5': 8 } }, 'no_tag:v1.10.4'],
  ['no tag for the first passing version', { tags: { 'v1.10.4': 0 } }, 'no_tag:v1.10.5'],
  ['tags on different branches', { notAncestor: true }, 'not_ancestor'],
]) {
  test(`bisectCommit: ${name} is version_level ${reason}; nothing is checked out`, async (t) => {
    const env = await bisectEnv(t, scenario);
    assert.deepEqual(await bisectCommit(env.input), versionLevel(reason, 0));
    assert.ok(!env.repo.log.some((l) => /checkout|test|bisect (start|run)/.test(l)), env.repo.log.join());
  });
}

for (const [name, scenario, reason] of [
  ['the last failing version passes', { fixedAt: 0 }, 'ends_differ:v1.10.4 fixed'],
  ['the last failing version cannot run', { untestable: [0] }, 'ends_differ:v1.10.4 untestable'],
  ['the first passing version fails', { fixedAt: 99 }, 'ends_differ:v1.10.5 broken'],
  ['the first passing version cannot run', { untestable: [8] }, 'ends_differ:v1.10.5 untestable'],
]) {
  test(`bisectCommit: ${name} → no bisect, ${reason}`, async (t) => {
    const env = await bisectEnv(t, scenario);
    const result = await bisectCommit(env.input);
    assert.deepEqual(result, versionLevel(reason, Object.keys(await savedIn(env.progress)).length));
    assert.ok(!env.repo.log.includes('bisect start') && !env.repo.log.includes('bisect run'));
  });
}

test('bisectCommit: commits that cannot be tested are skipped; only those left is untestable_commits', async (t) => {
  const skipped = await bisectEnv(t, { untestable: [2, 6] });
  assert.equal((await bisectCommit(skipped.input)).commit, shaOf(5));
  const stuck = await bisectEnv(t, { untestable: [4, 5] });
  const result = await bisectCommit(stuck.input);
  assert.deepEqual(result, versionLevel('untestable_commits', result.tested));
  assert.equal(stuck.repo.log.at(-1), 'bisect reset');
});

test('bisectCommit: the step cap counts both ends and the commits of earlier runs', async (t) => {
  const env = await bisectEnv(t, {}, { maxCommits: 3 });
  assert.deepEqual(await bisectCommit(env.input), versionLevel('step_cap', 3));
  assert.equal(env.repo.builds.length, 3, 'two ends and one commit');
  assert.equal(env.repo.log.at(-1), 'bisect reset');
  env.repo.builds.length = 0;
  assert.deepEqual(await bisectCommit(env.input), versionLevel('step_cap', 3));
  assert.deepEqual(env.repo.builds, [], 'a rerun gets no new allowance');
  assert.equal((await bisectCommit({ ...env.input, maxCommits: 20 })).commit, shaOf(5));
});

test('bisectCommit: past the time cap no new commit is tested, and saved ones still answer', async (t) => {
  const env = await bisectEnv(t, { stepNow: NOW + 2000 }, { timeoutMs: 1000 });
  assert.deepEqual(await bisectCommit(env.input), versionLevel('time_cap', 2));
  env.repo.scenario.stepNow = NOW;
  assert.equal((await bisectCommit(env.input)).outcome, 'found');
  env.repo.scenario.stepNow = NOW + 2000;
  env.repo.builds.length = 0;
  assert.equal((await bisectCommit(env.input)).commit, shaOf(5), 'every commit it needs is saved');
  assert.deepEqual(env.repo.builds, []);
});

test('bisectCommit: another failure of git bisect run is bisect_failed with its exit code', async (t) => {
  const env = await bisectEnv(t, { bisectOutput: { code: 4, stdout: 'something odd\n' } });
  assert.deepEqual(await bisectCommit(env.input), versionLevel('bisect_failed:4', 2));
  assert.equal(env.repo.log.at(-1), 'bisect reset');
});

test('bisectCommit: killed in the middle, a rerun tests no commit twice and finds the commit', async (t) => {
  const env = await bisectEnv(t, { killAfter: 1 });
  await assert.rejects(bisectCommit(env.input), /the process was killed/);
  assert.equal(env.repo.log.at(-1), 'bisect reset', 'the bisect state is reset');
  const before = Object.keys(await savedIn(env.progress)).length;
  assert.equal(before, 3);
  env.repo.scenario.killAfter = undefined;
  const result = await bisectCommit(env.input);
  assert.equal(result.commit, shaOf(5));
  assert.ok(result.tested > before);
  assert.equal(env.repo.builds.length, result.tested);
  assert.equal(new Set(env.repo.builds).size, env.repo.builds.length);
});

test('bisectCommit: a changed proof starts afresh', async (t) => {
  const env = await bisectEnv(t);
  const { tested } = await bisectCommit(env.input);
  writeFiles(env.root, { 'proof.test.cjs': `${PROOF}// changed\n` });
  env.repo.builds.length = 0;
  await bisectCommit(env.input);
  assert.equal(env.repo.builds.length, tested);
});

test('bisectCommit: a failing checkout or start throws git_failed with at most 200 characters; the state is reset', async (t) => {
  const checkout = await bisectEnv(t, { fail: { checkout: { stderr: 'fatal: no checkout' } } });
  await assert.rejects(bisectCommit(checkout.input), { message: 'git_failed:checkout:fatal: no checkout' });
  const start = await bisectEnv(t, { fail: { start: { stderr: 'e'.repeat(300) } } });
  await assert.rejects(bisectCommit(start.input), { message: `git_failed:start:${'e'.repeat(200)}` });
  assert.equal(start.repo.log.at(-1), 'bisect reset');
  assert.equal(start.repo.state.bisecting, false);
});

test('bisectCommit: the first bisect reset may fail (no bisect to reset)', async (t) => {
  const env = await bisectEnv(t, { fail: { reset: { code: 1, stderr: 'We are not bisecting.' } } });
  assert.equal((await bisectCommit(env.input)).outcome, 'found');
});

test('bisectCommit: bad input is a TypeError and runs no git', async (t) => {
  const env = await bisectEnv(t);
  for (const patch of [
    { worktree: 'relative' }, { forkDir: 'relative' }, { cacheDir: 'relative' }, { proofFile: 'relative' },
    { lastBad: 'v1.10.4' }, { lastBad: '1.10' }, { firstGood: undefined }, { firstGood: '--all' },
    { issue: 0 }, { issue: '1272' }, { tz: '' }, { tz: undefined },
    { maxCommits: 0 }, { maxCommits: 1.5 }, { timeoutMs: 0 }, { timeoutMs: '5' },
  ]) {
    await assert.rejects(async () => bisectCommit({ ...env.input, ...patch }), TypeError, JSON.stringify(patch));
  }
  assert.deepEqual(env.repo.calls, []);
});

// ---------------------------------------------------------------------------
// the real git and the real script, in a throwaway repository
// ---------------------------------------------------------------------------

/** Why git can't start its sh here (`git bisect run` needs it), or false when it can. */
async function shUnavailable() {
  try {
    const probe = await defaultRun('git', ['-c', 'alias.probe=!exit 0', 'probe'], { timeout: 20000 });
    return probe.code === 0 ? false : `git can't start its sh here: exit ${probe.code} ${probe.stderr.trim().slice(0, 100)}`;
  } catch (error) {
    return `git can't start: ${error.message}`;
  }
}
const NO_SH = await shUnavailable();

/** Six commits of a tiny dayjs, v1.0.0 on the first and v1.0.1 on the last; commit 3 fixes the bug, commit 2 can't be built. */
async function realRepo(t) {
  const root = await tempDir(t);
  const forkDir = path.join(root, 'fork clone');
  const git = async (...args) => {
    const result = await defaultRun('git', args, { cwd: forkDir });
    assert.equal(result.code, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  writeFiles(forkDir, { '.gitignore': 'node_modules\n' });
  await git('init', '--quiet');
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false'], ['core.autocrlf', 'false']]) {
    await git('config', key, value);
  }
  const shas = [];
  for (let i = 0; i < 6; i += 1) {
    const body = i === 2 ? 'SYNTAX_ERROR\n' : `export default () => '${i >= 3 ? 'fixed' : 'broken'}';\n`;
    writeFiles(forkDir, { 'src/index.js': `// commit ${i}\n${body}` });
    await git('add', '.');
    await git('commit', '--quiet', '--no-verify', '-m', `commit ${i}`);
    shas.push(await git('rev-parse', 'HEAD'));
  }
  await git('tag', 'v1.0.0', shas[0]);
  await git('tag', 'v1.0.1', shas[5]);
  writeFakeBabel(forkDir);
  writeFiles(root, { 'proof.test.cjs': PROOF });
  const { dir: worktree, outcome } = await prepareWorktree({ forkDir, workRoot: path.join(root, 'work dir'), issue: 1, ref: shas[0] });
  assert.equal(outcome, 'created');
  return { root, forkDir, worktree, shas, git, cacheDir: path.join(root, 'cache dir'), proofFile: path.join(root, 'proof.test.cjs') };
}

test('the real script answers git with 0, 1, 125 and 255 for the commit checked out in its folder', { timeout: 300000 }, async (t) => {
  const env = await realRepo(t);
  const progress = path.join(env.cacheDir, 'progress.json');
  const step = async (index, deadline = Date.now() + 600000) => {
    const checkout = await defaultRun('git', ['checkout', '--detach', '--force', env.shas[index]], { cwd: env.worktree });
    assert.equal(checkout.code, 0, checkout.stderr);
    return defaultRun(process.execPath, [
      BISECT_SCRIPT, '--fork', env.forkDir, '--proof', env.proofFile, '--tz', 'UTC', '--cache', env.cacheDir, '--progress', progress,
      '--max-commits', '3', '--deadline', String(deadline),
    ], { cwd: env.worktree });
  };
  const late = await step(0, 1);
  assert.equal(late.code, 255);
  assert.ok(late.stdout.includes(CAP_MARKERS.time));
  for (const [index, outcome, code] of [[0, 'broken', 0], [3, 'fixed', 1], [2, 'untestable', 125]]) {
    const result = await step(index);
    assert.equal(result.code, code, result.stdout + result.stderr);
    assert.ok(result.stdout.includes(`bisect_step: ${env.shas[index].slice(0, 10)} ${outcome} `), result.stdout);
  }
  const full = await step(4);
  assert.equal(full.code, 255);
  assert.ok(full.stdout.includes(CAP_MARKERS.steps));
  assert.equal((await step(3)).code, 1, 'a saved commit still answers');
});

test('git bisect run finds the fixing commit in a real repository, and a rerun tests nothing again', { skip: NO_SH, timeout: 600000 }, async (t) => {
  const env = await realRepo(t);
  const ends = [];
  const input = {
    issue: 1, worktree: env.worktree, forkDir: env.forkDir, cacheDir: env.cacheDir, proofFile: env.proofFile, tz: 'UTC',
    lastBad: '1.0.0', firstGood: '1.0.1', test: async (i) => { const out = await testCommit(i); ends.push([i.sha, out.outcome, out.saved]); return out; },
  };
  // Commit 2 can't be built and lies between the last broken (1) and the first fixed one (3), so git can't name the commit.
  const first = await bisectCommit(input);
  assert.deepEqual(ends.map(([sha, outcome]) => [sha, outcome]), [[env.shas[0], 'broken'], [env.shas[5], 'fixed']]);
  assert.equal(first.outcome, 'version_level');
  assert.equal(first.reason, 'untestable_commits');

  // A second range, in which every commit can be built.
  const later = [];
  for (const text of ['broken', 'broken', 'fixed', 'fixed', 'fixed']) {
    writeFiles(env.forkDir, { 'src/index.js': `// later ${later.length}\nexport default () => '${text}';\n` });
    await env.git('commit', '--quiet', '--no-verify', '-am', `later ${later.length}`);
    later.push(await env.git('rev-parse', 'HEAD'));
  }
  await env.git('tag', 'v1.0.2', later[0]);
  await env.git('tag', 'v1.0.3', later[4]);
  const range = { ...input, lastBad: '1.0.2', firstGood: '1.0.3' };
  const found = await bisectCommit(range);
  assert.equal(found.outcome, 'found', JSON.stringify(found));
  assert.equal(found.commit, later[2]);
  assert.equal(found.summary, `found ${later[2].slice(0, 10)} (${found.tested} commits tested)`);
  ends.length = 0;
  assert.deepEqual(await bisectCommit(range), found);
  assert.ok(ends.every(([, , saved]) => saved), 'both ends were saved');
  const log = await defaultRun('git', ['bisect', 'log'], { cwd: env.worktree });
  assert.notEqual(log.code, 0, 'no bisect is left in the worktree');
  assert.equal(await env.git('rev-parse', 'HEAD'), later[4], 'the fork itself did not move');
  assert.equal((await removeWorktree({ forkDir: env.forkDir, dir: env.worktree })).outcome, 'removed');
});
