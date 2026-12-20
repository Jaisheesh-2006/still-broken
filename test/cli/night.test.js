// Black-box tests of src/cli/night.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { nightCommand } from '../../src/cli/night.js';
import { defaultNightId, runNight, stateFileFor } from '../../src/workflow/night.js';
import { NOW, makeTools, tempRoot } from '../fixtures/workflow/fakes.js';

const env = () => ({
  TIRION_EXE: path.resolve('C:\\t\\tirion.exe'),
  REPRODUCER_MODEL: 'claude-opus-5-5',
  SCEPTIC_MODEL: 'claude-sonnet-5-5',
  TIRION_SESSION_COST_CAP_USD: '1',
  NIGHT_BUDGET_USD: '5',
  AUDIT_LOG_KEY: '0123456789abcdef',
  GITHUB_TOKEN: 'gh-token-x',
  SONAR_TOKEN: 'sonar-token-x',
});

function harness(overrides = {}) {
  const out = [];
  const err = [];
  const runs = [];
  const reads = [];
  const input = {
    env: env(),
    root: path.resolve('C:\\repo root'),
    now: () => NOW,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
    exists: () => true,
    readText: async (file) => { reads.push(file); return '[{"issue":929,"verdict":"secret-verdict-x"},{"issue":933,"note":"n"}]'; },
    run: async (night) => { runs.push(night); return { exitCode: 0, reason: 'done', counts: {}, costUsd: 0, results: [] }; },
    ...overrides,
  };
  return { input, out, err, runs, reads };
}

test('no arguments: usage on printError, exit 2, nothing run', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: [] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.length >= 1);
  assert.equal(h.runs.length, 0);
});

for (const argv of [
  ['--issues', '929', '--dev'], ['--issues', 'abc'], ['--hours', '2'], ['--issues', '1', '--hours', '30'], ['--bogus'],
  ['--issues', '929', '--night-id', 'n'.repeat(65)], ['--issues', '929', '--night-id', 'a/b'],
]) {
  test(`bad arguments ${JSON.stringify(argv)}: exit 2`, async () => {
    const h = harness();
    const result = await nightCommand({ ...h.input, argv });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.err.length >= 1);
    assert.equal(h.runs.length, 0);
  });
}

test('--issues runs the night with the parsed options, the env config and the default night id', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929,933', '--hours', '2'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.result.reason, 'done');
  assert.equal(h.runs.length, 1);
  const night = h.runs[0];
  assert.deepEqual(night.issues, [929, 933]);
  assert.equal(night.hours, 2);
  assert.equal(night.nightId, defaultNightId(NOW));
  assert.equal(night.nightBudgetUsd, 5);
  assert.equal(night.auditKey, '0123456789abcdef');
  assert.equal(night.config.root, h.input.root);
  assert.equal(night.config.tirionExe, env().TIRION_EXE);
  assert.equal(night.config.reproducerModel, 'claude-opus-5-5');
  assert.equal(night.config.scepticModel, 'claude-sonnet-5-5');
  assert.equal(night.config.costCapUsd, 1);
  assert.equal(night.config.gate, true, 'the gate is on by default');
  assert.equal(night.config.guardHook, true, 'the hook is on by default');
  assert.equal(night.maxRequests ?? null, null, 'no NIGHT_MAX_REQUESTS: no request limit');
  assert.equal(h.reads.length, 0, 'dev.json is not read without --dev');
});

test('--night-id is used as given', async () => {
  const h = harness();
  await nightCommand({ ...h.input, argv: ['--issues', '929', '--night-id', 'trial-1'] });
  assert.equal(h.runs[0].nightId, 'trial-1');
});

test('--night-id of 64 characters is accepted', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929', '--night-id', 'n'.repeat(64)] });
  assert.equal(result.exitCode, 0);
  assert.equal(h.runs[0].nightId, 'n'.repeat(64));
});

for (const code of [0, 1, 2]) {
  test(`the night's exit code ${code} and result pass through`, async () => {
    const night = { exitCode: code, reason: code === 2 ? 'night_already_running' : 'done', counts: {}, costUsd: 0, results: [] };
    const h = harness({ run: async () => night });
    const result = await nightCommand({ ...h.input, argv: ['--issues', '929'] });
    assert.equal(result.exitCode, code);
    assert.deepEqual(result.result, night);
  });
}

test('--dev reads only the issue numbers of <root>/eval/dev.json', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--dev'] });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(h.reads, [path.join(h.input.root, 'eval', 'dev.json')]);
  assert.deepEqual(h.runs[0].issues, [929, 933]);
  assert.ok(!JSON.stringify(h.runs[0]).includes('secret-verdict-x'), 'no verdict reaches the night');
});

for (const [name, readText] of [
  ['unreadable', async () => { throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }); }],
  ['not JSON', async () => 'nope'],
  ['empty', async () => '[]'],
  ['an object', async () => '{"issue":929}'],
  ['an entry without an issue', async () => '[{"verdict":"x"}]'],
]) {
  test(`--dev with a dev.json that is ${name}: exit 2, nothing run`, async () => {
    const h = harness({ readText });
    const result = await nightCommand({ ...h.input, argv: ['--dev'] });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.err.length >= 1);
    assert.equal(h.runs.length, 0);
  });
}

test('--night-id that git would refuse (a..b): exit 2, invalid --night-id, nothing run', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--dev', '--night-id', 'a..b'] });
  assert.equal(result.exitCode, 2);
  assert.ok(h.err.join('\n').includes('invalid --night-id'), h.err.join('\n'));
  assert.equal(h.runs.length, 0);
});

test('equal models: exit 2 with the stated message, nothing run', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, env: { ...env(), SCEPTIC_MODEL: 'claude-opus-5-5' }, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  // The CLI may prefix each line (it prints 'error: <message>'); the contract fixes only the message.
  assert.ok(h.err.some((line) => line.includes('REPRODUCER_MODEL and SCEPTIC_MODEL must differ')), JSON.stringify(h.err));
  assert.equal(h.runs.length, 0);
});

test('missing environment: one error line per problem, exit 2', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, env: {}, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  for (const name of ['TIRION_EXE', 'REPRODUCER_MODEL', 'SCEPTIC_MODEL', 'NIGHT_BUDGET_USD', 'AUDIT_LOG_KEY']) {
    assert.ok(h.err.some((line) => line.includes(name)), name);
  }
  assert.equal(h.runs.length, 0);
});

test('a TIRION_EXE that does not exist (checked with exists): exit 2', async () => {
  const seen = [];
  const h = harness({ exists: (f) => { seen.push(f); return false; } });
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(seen.includes(env().TIRION_EXE));
  assert.ok(h.err.some((line) => line.includes('TIRION_EXE')));
});

test('end to end with the real runNight and fake tools: exit 0 and the summary line', async (t) => {
  const root = await tempRoot(t, 'still broken cli ');
  const fake = makeTools();
  const printed = [];
  const run = (night) => runNight({
    ...night,
    // Keep worktrees and the fork out of the project; the tools are fakes, so nothing is spawned.
    config: { ...night.config, workRoot: path.join(root, 'work'), forkDir: path.join(root, 'fork') },
    print: (line) => printed.push(line),
    deps: {
      stepTools: fake.tools,
      killLeftovers: async () => ({ found: [], killed: [], failed: [] }),
      resetWorktree: async (i) => ({ outcome: 'clean', dir: i.dir }),
      timeoutSignal: () => new AbortController().signal,
    },
  });
  const h = harness({ root, run });
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929', '--night-id', 'cli-e2e', '--no-gate'] });
  assert.equal(result.exitCode, 0);
  assert.equal(result.result.reason, 'done');
  assert.ok(printed.includes('night cli-e2e stopped (done): 1 done, 0 skipped, 0 failed, 0 paused, 0 not started; Tirion $0.2500 of $5.0000'),
    JSON.stringify(printed));
  assert.ok(fake.calls.runTirion.length > 0);
  assert.ok(fake.calls.runTirion.every((c) => c.nightId === 'cli-e2e'), 'the --night-id reaches every Tirion call');
  assert.ok(existsSync(stateFileFor(root, 'cli-e2e')), 'the night has its own checkpoint file');
});

// ---------- gate, hook and request limit ----------

for (const missing of ['GITHUB_TOKEN', 'SONAR_TOKEN']) {
  test(`the gate on without ${missing}: exit 2 with the stated message, nothing run`, async () => {
    const h = harness();
    const e = env();
    delete e[missing];
    const result = await nightCommand({ ...h.input, env: e, argv: ['--issues', '929'] });
    assert.deepEqual(result, { exitCode: 2, result: null });
    assert.ok(h.err.some((line) => line.includes('the SonarQube gate needs GITHUB_TOKEN and SONAR_TOKEN (or pass --no-gate)')), JSON.stringify(h.err));
    assert.equal(h.runs.length, 0);
  });
}

test('--no-gate runs without either token and puts gate false in the config', async () => {
  const h = harness();
  const e = env();
  delete e.GITHUB_TOKEN;
  delete e.SONAR_TOKEN;
  const result = await nightCommand({ ...h.input, env: e, argv: ['--issues', '929', '--no-gate'] });
  assert.equal(result.exitCode, 0);
  assert.equal(h.runs[0].config.gate, false);
  assert.equal(h.runs[0].config.guardHook, true);
});

test('--no-hook puts guardHook false in the config and leaves the gate on', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, argv: ['--issues', '929', '--no-hook'] });
  assert.equal(result.exitCode, 0);
  assert.equal(h.runs[0].config.guardHook, false);
  assert.equal(h.runs[0].config.gate, true);
});

test('NIGHT_MAX_REQUESTS reaches runNight as maxRequests', async () => {
  const h = harness();
  await nightCommand({ ...h.input, env: { ...env(), NIGHT_MAX_REQUESTS: '400' }, argv: ['--issues', '929'] });
  assert.equal(h.runs[0].maxRequests, 400);
});

test('an invalid NIGHT_MAX_REQUESTS is refused: exit 2, nothing run', async () => {
  const h = harness();
  const result = await nightCommand({ ...h.input, env: { ...env(), NIGHT_MAX_REQUESTS: '0' }, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.some((line) => line.includes('NIGHT_MAX_REQUESTS')), JSON.stringify(h.err));
  assert.equal(h.runs.length, 0);
});

// ---------- --backlog ----------

const NPM = {
  versions: ['1.8.27', '1.8.28', '1.9.0'],
  time: { '1.8.27': '2020-05-01T00:00:00Z', '1.8.28': '2020-06-01T00:00:00Z', '1.9.0': '2020-07-01T00:00:00Z' },
};

function openIssue(number, createdAt, body = '```js\ndayjs().format()\n```\nexpected a value') {
  return { number, title: `issue ${number}`, body, createdAt, labels: [], state: 'open', url: `https://github.com/iamkun/dayjs/issues/${number}` };
}

function backlogHarness({ fetched, fetchIssues, readText } = {}) {
  const calls = { fetchIssues: [], npmVersions: [] };
  const fakeFetch = async () => { throw new Error('no network in tests'); };
  const files = {
    dev: '[{"issue":929,"verdict":"secret-verdict-x"},{"issue":933}]',
    holdout: '[{"issue":1272,"verdict":"secret-verdict-y"}]',
  };
  const h = harness({
    readText: readText ?? (async (file) => {
      h.reads.push(file);
      if (file === path.join(h.input.root, 'eval', 'dev.json')) return files.dev;
      if (file === path.join(h.input.root, 'eval', 'holdout.json')) return files.holdout;
      throw new Error(`unexpected read ${file}`);
    }),
    backlogDeps: {
      fetch: fakeFetch,
      npmVersions: async (input) => { calls.npmVersions.push(input); return NPM; },
      fetchIssues: fetchIssues ?? (async (input) => {
        calls.fetchIssues.push(input);
        return {
          outcome: 'network', fetchedAt: '2026-12-20T00:00:00Z', resetAt: null,
          issues: fetched ?? [
            openIssue(2000, '2020-06-20T00:00:00Z'),
            openIssue(929, '2020-06-12T00:00:00Z'),
            openIssue(3000, '2020-06-25T00:00:00Z', 'no code here'),
            openIssue(1500, '2020-06-10T00:00:00Z'),
          ],
        };
      }),
    },
  });
  return { ...h, calls, fakeFetch };
}

test('--backlog runs dev, then holdout, then the open issues oldest first, and prints the backlog line', async () => {
  const h = backlogHarness();
  const result = await nightCommand({ ...h.input, argv: ['--backlog', '--hours', '6.5'] });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(h.runs[0].issues, [929, 933, 1272, 1500, 2000]);
  assert.equal(h.runs[0].hours, 6.5);
  assert.ok(h.out.includes('backlog: 2 dev, 1 holdout, 2 open issues (1 dropped by pick_candidates)'), JSON.stringify(h.out));
  assert.ok(!JSON.stringify(h.runs[0]).includes('secret-verdict'), 'no verdict reaches the night');
  assert.deepEqual(h.reads.map((f) => path.basename(f)).sort(), ['dev.json', 'holdout.json']);
});

test('--backlog gives fetchIssues the token and the injected fetch, and npmVersions the injected fetch', async () => {
  const h = backlogHarness();
  await nightCommand({ ...h.input, argv: ['--backlog'] });
  assert.equal(h.calls.fetchIssues.length, 1);
  assert.equal(h.calls.fetchIssues[0].token, 'gh-token-x');
  assert.equal(h.calls.fetchIssues[0].fetch, h.fakeFetch);
  assert.equal(h.calls.npmVersions.length, 1);
  assert.equal(h.calls.npmVersions[0].fetch, h.fakeFetch);
});

test('--backlog with a rate_limited outcome: exit 2, nothing run', async () => {
  const h = backlogHarness({ fetchIssues: async () => ({ outcome: 'rate_limited', fetchedAt: null, resetAt: '2026-12-20T01:00:00Z', issues: [] }) });
  const result = await nightCommand({ ...h.input, argv: ['--backlog'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.length >= 1);
  assert.equal(h.runs.length, 0);
});

// ---------- the real defaults (readText, exists, backlogDeps.fetch), against a temp root ----------

async function realNightRoot(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'night real '));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'eval'), { recursive: true });
  await writeFile(path.join(root, 'eval', 'dev.json'), '[{"issue":11,"verdict":"secret-verdict-z"},{"issue":12}]');
  await writeFile(path.join(root, 'eval', 'holdout.json'), '[{"issue":21,"verdict":"secret-verdict-w"}]');
  const exe = path.join(root, 'tirion.exe');
  await writeFile(exe, '');
  return { root, exe };
}

function realHarness(root, overrides = {}) {
  const h = harness({ root, ...overrides });
  delete h.input.exists;
  delete h.input.readText;
  return h;
}

test('defaults: a TIRION_EXE that does not exist on disk fails readNightEnv, so nothing runs', async (t) => {
  const { root } = await realNightRoot(t);
  const h = realHarness(root);
  const result = await nightCommand({ ...h.input, env: { ...env(), TIRION_EXE: path.join(root, 'missing', 'tirion.exe') }, argv: ['--issues', '929'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.some((l) => l.includes('TIRION_EXE')), JSON.stringify(h.err));
  assert.equal(h.runs.length, 0);
});

test('defaults: an existing TIRION_EXE and the real readText read <root>/eval/dev.json for --dev', async (t) => {
  const { root, exe } = await realNightRoot(t);
  const h = realHarness(root);
  const result = await nightCommand({ ...h.input, env: { ...env(), TIRION_EXE: exe }, argv: ['--dev', '--night-id', 'real-dev'] });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(h.runs[0].issues, [11, 12]);
  assert.ok(!JSON.stringify(h.runs[0]).includes('secret-verdict'));
});

test('defaults: the real readText fails for a missing dev.json, so --dev exits 2', async (t) => {
  const { root, exe } = await realNightRoot(t);
  await rm(path.join(root, 'eval', 'dev.json'));
  const h = realHarness(root);
  const result = await nightCommand({ ...h.input, env: { ...env(), TIRION_EXE: exe }, argv: ['--dev'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.equal(h.runs.length, 0);
});

test('defaults: --backlog with only fetchIssues and npmVersions faked uses globalThis.fetch and the real holdout reader', async (t) => {
  const { root, exe } = await realNightRoot(t);
  const seen = [];
  const h = realHarness(root, {
    backlogDeps: {
      fetchIssues: async (input) => { seen.push(input.fetch); return { outcome: 'network', fetchedAt: '2026-12-20T00:00:00Z', resetAt: null, issues: [] }; },
      npmVersions: async (input) => { seen.push(input.fetch); return NPM; },
    },
  });
  const result = await nightCommand({ ...h.input, env: { ...env(), TIRION_EXE: exe }, argv: ['--backlog'] });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(h.runs[0].issues, [11, 12, 21]);
  assert.equal(seen.length, 2);
  for (const f of seen) assert.equal(f, globalThis.fetch);
});

test('defaults: --backlog with a missing holdout.json under the real reader exits 2', async (t) => {
  const { root, exe } = await realNightRoot(t);
  await rm(path.join(root, 'eval', 'holdout.json'));
  const h = realHarness(root, { backlogDeps: { fetchIssues: async () => ({ outcome: 'network', issues: [] }), npmVersions: async () => NPM } });
  const result = await nightCommand({ ...h.input, env: { ...env(), TIRION_EXE: exe }, argv: ['--backlog'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.equal(h.runs.length, 0);
});

test('--backlog with a fetch error: exit 2 and the message names the open issues', async () => {
  const h = backlogHarness({ fetchIssues: async () => { throw new Error('boom'); } });
  const result = await nightCommand({ ...h.input, argv: ['--backlog'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.some((line) => line.includes('cannot read the open issues') && line.includes('boom')), JSON.stringify(h.err));
  assert.equal(h.runs.length, 0);
});

test('--backlog with an unreadable holdout.json: exit 2, nothing run', async () => {
  const root = path.resolve('C:\\repo root');
  const h = backlogHarness({
    readText: async (file) => {
      if (file === path.join(root, 'eval', 'holdout.json')) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' });
      return '[{"issue":929},{"issue":933}]';
    },
  });
  const result = await nightCommand({ ...h.input, argv: ['--backlog'] });
  assert.deepEqual(result, { exitCode: 2, result: null });
  assert.ok(h.err.length >= 1);
  assert.equal(h.runs.length, 0);
});
