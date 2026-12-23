import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRecordArgs, recordIssue } from '../../src/cli/record.js';

const fixtureDir = fileURLToPath(new URL('../fixtures/cli/', import.meta.url));
const PROOF_SOURCE = await readFile(path.join(fixtureDir, 'proof-929.cjs'), 'utf8');
const ISSUE = JSON.parse(await readFile(path.join(fixtureDir, 'issue-929.json'), 'utf8'));

const NOW = Date.UTC(2026, 11, 19, 1, 2, 3);
const REPORTED = '1.8.28';
const LATEST = '1.11.19';
const TEST_FILE = 'repro/929.test.cjs';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function makeRun(version, outcome, extra = {}) {
  return {
    outcome,
    reason: `${outcome} on ${version}`,
    version,
    tz: 'UTC',
    tzOffsetMinutes: 0,
    tests: { passed: 0, failed: 1, skipped: 0 },
    failures: [{ name: `failure on ${version}` }],
    assertions: [{ method: 'toBe', expected: `expected-${version}` }],
    durationMs: 12,
    stderrTail: '',
    ...extra,
  };
}

function runEntry(run) {
  return {
    version: run.version,
    outcome: run.outcome,
    reason: run.reason,
    tz: run.tz,
    tzOffsetMinutes: run.tzOffsetMinutes,
    tests: run.tests,
    failures: run.failures,
  };
}

/**
 * Builds a temp root (with spaces in its name), a fake test file, and fake tools that record
 * every call in order. `toolOverrides` replace single tools; `inputOverrides` replace input fields.
 */
async function setup(t, { toolOverrides = {}, inputOverrides = {}, runOutcomes = {} } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken record-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'repro'), { recursive: true });
  await writeFile(path.join(root, TEST_FILE), PROOF_SOURCE);

  const calls = [];
  const printed = [];
  const fakeFetch = () => {
    throw new Error('the network must not be used');
  };
  const record = (name, args) => calls.push({ name, args });

  const tools = {
    fetchIssue: async (args) => {
      record('fetchIssue', args);
      return { outcome: 'network', issue: { ...ISSUE } };
    },
    npmVersions: async (args) => {
      record('npmVersions', args);
      return {
        outcome: 'network',
        latest: LATEST,
        versions: [REPORTED, '1.9.0', LATEST],
        time: { [REPORTED]: '2020-06-01T00:00:00Z', [LATEST]: '2026-01-01T00:00:00Z' },
      };
    },
    pickCandidates: (args) => {
      record('pickCandidates', args);
      return {
        candidates: [
          { number: ISSUE.number, title: ISSUE.title, reportedVersion: REPORTED, versionSource: 'body' },
        ],
        dropped: [],
      };
    },
    installVersion: async (args) => {
      record('installVersion', args);
      return {
        outcome: 'installed',
        version: args.version,
        dir: path.join(root, '.cache', `dayjs-${args.version}`),
        reason: '',
      };
    },
    runRepro: async (args) => {
      record('runRepro', args);
      return makeRun(args.expectedVersion, runOutcomes[args.expectedVersion] ?? 'failed_assertion', {
        tz: args.tz,
      });
    },
    checkTest: (args) => {
      record('checkTest', args);
      return { ok: true, reasons: [], checked: [] };
    },
    decideVerdict: (args) => {
      record('decideVerdict', args);
      return { verdict: 'still_broken', reason: 'fails on both versions', final: true };
    },
    writeRecord: async (args) => {
      record('writeRecord', args);
      return { ...args.record, savedAt: '2026-12-19T01:02:03.000Z' };
    },
    readRecord: async (args) => {
      record('readRecord', args);
      return null;
    },
    appendLog: async (args) => {
      record('appendLog', args);
      return { file: path.join(args.runsDir, 'night.jsonl'), line: 'fake line' };
    },
  };
  for (const [name, override] of Object.entries(toolOverrides)) {
    tools[name] = (args) => {
      record(name, args);
      return override(args);
    };
  }

  const now = () => NOW;
  const input = {
    issue: ISSUE.number,
    testFile: TEST_FILE,
    root,
    token: 'test-token',
    fetch: fakeFetch,
    now,
    print: (line) => printed.push(line),
    nightId: 'night-test',
    tools,
    ...inputOverrides,
  };

  const callsOf = (name) => calls.filter((c) => c.name === name).map((c) => c.args);
  return { root, calls, printed, tools, input, now, fakeFetch, callsOf, logs: () => callsOf('appendLog') };
}

function assertExit2(result, reason, env) {
  assert.equal(result.exitCode, 2);
  assert.equal(result.reason, reason);
  assert.equal(result.verdict, null);
  assert.equal(result.record, null);
  assert.equal(env.callsOf('writeRecord').length, 0, 'no ledger record is written on exit code 2');
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// parseRecordArgs
// ---------------------------------------------------------------------------

test('parseRecordArgs: the contract example', () => {
  assert.deepEqual(parseRecordArgs(['929', 'proofs/929.test.cjs', '--tz', 'Europe/London']), {
    ok: true,
    options: {
      issue: 929,
      testFile: 'proofs/929.test.cjs',
      tz: 'Europe/London',
      reportedVersion: null,
      fixVersion: null,
      attempt: 1,
    },
  });
});

test('parseRecordArgs: defaults are tz UTC, no versions, attempt 1', () => {
  assert.deepEqual(parseRecordArgs(['929', 'a.test.cjs']), {
    ok: true,
    options: { issue: 929, testFile: 'a.test.cjs', tz: 'UTC', reportedVersion: null, fixVersion: null, attempt: 1 },
  });
});

test('parseRecordArgs: all flags are read', () => {
  assert.deepEqual(
    parseRecordArgs(['12', 'a.test.cjs', '--tz', 'Asia/Kolkata', '--version', '1.8.28', '--fix', '1.9.0', '--attempt', '2']),
    {
      ok: true,
      options: {
        issue: 12,
        testFile: 'a.test.cjs',
        tz: 'Asia/Kolkata',
        reportedVersion: '1.8.28',
        fixVersion: '1.9.0',
        attempt: 2,
      },
    },
  );
});

test('parseRecordArgs: flags may come before, between or after the positionals', () => {
  const expected = {
    ok: true,
    options: { issue: 7, testFile: 'x.test.cjs', tz: 'America/New_York', reportedVersion: null, fixVersion: null, attempt: 3 },
  };
  assert.deepEqual(parseRecordArgs(['--tz', 'America/New_York', '--attempt', '3', '7', 'x.test.cjs']), expected);
  assert.deepEqual(parseRecordArgs(['7', '--tz', 'America/New_York', 'x.test.cjs', '--attempt', '3']), expected);
  assert.deepEqual(parseRecordArgs(['7', 'x.test.cjs', '--tz', 'America/New_York', '--attempt', '3']), expected);
});

test('parseRecordArgs: the issue must be a positive integer written in digits', () => {
  for (const bad of ['0', '-1', '9.5', 'abc', '1e3', '', '+5', '0x10']) {
    const result = parseRecordArgs([bad, 'a.test.cjs']);
    assert.equal(result.ok, false, `issue ${JSON.stringify(bad)} must be rejected`);
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.length > 0);
  }
  assert.equal(parseRecordArgs(['1', 'a.test.cjs']).ok, true);
  assert.equal(parseRecordArgs(['929', 'a.test.cjs']).options.issue, 929);
});

test('parseRecordArgs: a missing test file or missing issue is an error', () => {
  for (const argv of [[], ['929'], ['929', '--tz', 'UTC'], ['--tz', 'UTC']]) {
    const result = parseRecordArgs(argv);
    assert.equal(result.ok, false, JSON.stringify(argv));
    assert.ok(result.error.length > 0);
  }
});

test('parseRecordArgs: more than two positional arguments is an error', () => {
  const result = parseRecordArgs(['929', 'a.test.cjs', 'extra']);
  assert.equal(result.ok, false);
  assert.ok(result.error.length > 0);
});

test('parseRecordArgs: a flag without a value is an error', () => {
  for (const flag of ['--tz', '--version', '--fix', '--attempt']) {
    const result = parseRecordArgs(['929', 'a.test.cjs', flag]);
    assert.equal(result.ok, false, `${flag} with no value must be rejected`);
    assert.ok(result.error.length > 0);
  }
});

test('parseRecordArgs: --version and --fix must look like x.y.z', () => {
  for (const flag of ['--version', '--fix']) {
    for (const bad of ['1.2', 'v1.2.3', '1.2.3.4', 'latest', '1.2.x', '1.2.3-beta', '']) {
      const result = parseRecordArgs(['929', 'a.test.cjs', flag, bad]);
      assert.equal(result.ok, false, `${flag} ${JSON.stringify(bad)} must be rejected`);
      assert.ok(result.error.length > 0);
    }
    assert.equal(parseRecordArgs(['929', 'a.test.cjs', flag, '1.11.19']).ok, true);
  }
});

test('parseRecordArgs: --attempt must be a positive integer', () => {
  for (const bad of ['0', '-1', '1.5', 'abc', '']) {
    const result = parseRecordArgs(['929', 'a.test.cjs', '--attempt', bad]);
    assert.equal(result.ok, false, `--attempt ${JSON.stringify(bad)} must be rejected`);
    assert.ok(result.error.length > 0);
  }
  assert.equal(parseRecordArgs(['929', 'a.test.cjs', '--attempt', '2']).options.attempt, 2);
});

test('parseRecordArgs: an unknown flag is an error', () => {
  for (const argv of [['929', 'a.test.cjs', '--bogus', 'x'], ['929', 'a.test.cjs', '--bogus'], ['--nope', '929', 'a.test.cjs']]) {
    const result = parseRecordArgs(argv);
    assert.equal(result.ok, false, JSON.stringify(argv));
    assert.ok(result.error.length > 0);
  }
});

// ---------------------------------------------------------------------------
// recordIssue: exit code 2 (the proof tools could not run)
// ---------------------------------------------------------------------------

test('recordIssue: a missing test file exits 2 before any tool is called or logged', async (t) => {
  const env = await setup(t, { inputOverrides: { testFile: 'repro/does-not-exist.test.cjs' } });
  const result = await recordIssue(env.input);
  assertExit2(result, 'test_file_missing', env);
  assert.equal(env.calls.length, 0, 'no tool is called and nothing is logged');
});

test('recordIssue: a missing test file exits 2 even with the real tools', async (t) => {
  const env = await setup(t, { inputOverrides: { testFile: 'nope.test.cjs', tools: undefined } });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 2);
  assert.equal(result.reason, 'test_file_missing');
  assert.equal(result.verdict, null);
  assert.equal(result.record, null);
});

// The default checkProofSource is the real, pure one: setup() does not inject it, and the fixture proof passes it.

const NO_TOOLS_AFTER_SCREEN = [
  'fetchIssue',
  'npmVersions',
  'pickCandidates',
  'installVersion',
  'runRepro',
  'checkTest',
  'decideVerdict',
  'writeRecord',
  'readRecord',
  'appendLog',
];

async function setupWithProofSource(t, source, options = {}) {
  const env = await setup(t, options);
  await writeFile(path.join(env.root, TEST_FILE), source);
  return env;
}

function assertNothingHappened(env) {
  for (const name of NO_TOOLS_AFTER_SCREEN) {
    assert.equal(env.callsOf(name).length, 0, `${name} must not be called for an unsafe proof`);
  }
  assert.equal(env.logs().length, 0, 'nothing is logged');
}

test('recordIssue: a proof that requires a module outside the allow-list exits 2 as unsafe_proof (real checkProofSource)', async (t) => {
  const env = await setupWithProofSource(
    t,
    "const fs = require('fs');\nconst test = require('node:test');\ntest('t', () => { fs.readFileSync('x'); });\n",
  );
  const result = await recordIssue(env.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed', env);
  assertNothingHappened(env);
  assert.equal(await exists(path.join(env.root, 'proofs')), false, 'the proof is not copied');
  assert.equal(await exists(path.join(env.root, 'proofs', '929.test.cjs')), false);
  const errors = env.printed.filter((line) => line.startsWith('error: '));
  assert.equal(errors.length, 1);
  assert.ok(errors[0].includes('unsafe_proof:require_not_allowed'), errors[0]);
});

test('recordIssue: a proof that prints the result marker exits 2 as unsafe_proof (real checkProofSource)', async (t) => {
  const env = await setupWithProofSource(
    t,
    "const test = require('node:test');\nconst assert = require('node:assert/strict');\ntest('t', () => {\n  console.log('@@STILL_BROKEN_REPRO@@{}');\n  assert.equal(1, 2);\n});\n",
  );
  const result = await recordIssue(env.input);
  assertExit2(result, 'unsafe_proof:marker_in_source', env);
  assertNothingHappened(env);
});

test('recordIssue: a proof that uses process in code exits 2 as unsafe_proof (real checkProofSource)', async (t) => {
  const env = await setupWithProofSource(
    t,
    "const test = require('node:test');\ntest('t', () => { process.on('exit', () => {}); });\n",
  );
  const result = await recordIssue(env.input);
  assertExit2(result, 'unsafe_proof:forbidden_identifier', env);
  assertNothingHappened(env);
});

test('recordIssue: several unsafe reasons are joined with commas, in checkProofSource order', async (t) => {
  const env = await setupWithProofSource(
    t,
    "const fs = require('fs');\nconsole.log('@@STILL_BROKEN_REPRO@@');\n",
  );
  const result = await recordIssue(env.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed,marker_in_source', env);
  assertNothingHappened(env);
});

test('recordIssue: an allowed dayjs plugin require and words in comments pass the real screen', async (t) => {
  const source = [
    "const test = require('node:test');",
    "const assert = require('node:assert');",
    "const dayjs = require('dayjs');",
    "const plugin = require('dayjs/plugin/customParseFormat');",
    '// process, module and exports are only words in this comment',
    "test('t', () => { dayjs.extend(plugin); assert.equal(dayjs('2020-01-01').year(), 2020); });",
    '',
  ].join('\n');
  const env = await setupWithProofSource(t, source);
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(await readFile(path.join(env.root, 'proofs', '929.test.cjs'), 'utf8'), source);
});

test('recordIssue: checkProofSource gets the test file text as UTF-8, before any other tool', async (t) => {
  const source = "const assert = require('node:assert/strict');\n// caf\u00e9 \u2713\nassert.equal(1, 1);\n";
  const env = await setupWithProofSource(t, source, {
    toolOverrides: { checkProofSource: () => ({ ok: true, reasons: [] }) },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  const seen = env.callsOf('checkProofSource');
  assert.equal(seen.length, 1);
  assert.equal(seen[0], source);
  assert.equal(env.calls[0].name, 'checkProofSource');
  assert.equal(env.calls[1].name, 'fetchIssue');
});

test('recordIssue: an injected checkProofSource that is not ok exits 2 as unsafe_proof:<reasons> and stops everything', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      checkProofSource: () => ({ ok: false, reasons: ['require_not_allowed', 'marker_in_source'] }),
    },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed,marker_in_source', env);
  assertNothingHappened(env);
  assert.equal(await exists(path.join(env.root, 'proofs', '929.test.cjs')), false);
});

test('recordIssue: the missing-file check comes before checkProofSource', async (t) => {
  const env = await setup(t, {
    inputOverrides: { testFile: 'repro/does-not-exist.test.cjs' },
    toolOverrides: { checkProofSource: () => ({ ok: false, reasons: ['require_not_allowed'] }) },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, 'test_file_missing', env);
  assert.equal(env.calls.length, 0);
});

test('recordIssue: an unsafe proof exits 2 even with the real tools and no injected ones', async (t) => {
  const env = await setup(t, { inputOverrides: { tools: undefined } });
  await writeFile(path.join(env.root, TEST_FILE), "require('child_process');\n");
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 2);
  assert.equal(result.reason, 'unsafe_proof:require_not_allowed');
  assert.equal(result.verdict, null);
  assert.equal(result.record, null);
  assert.equal(await exists(path.join(env.root, 'proofs')), false);
  assert.equal(await exists(path.join(env.root, 'runs')), false, 'nothing is logged or written');
});

for (const outcome of ['rate_limited', 'not_found']) {
  test(`recordIssue: fetch outcome ${outcome} exits 2 as issue_unavailable`, async (t) => {
    const env = await setup(t, {
      toolOverrides: { fetchIssue: async () => ({ outcome, issue: null }) },
    });
    const result = await recordIssue(env.input);
    assertExit2(result, 'issue_unavailable', env);
    const logs = env.logs();
    assert.equal(logs.length, 1);
    assert.equal(logs[0].step, 'fetch_issue');
    assert.equal(logs[0].result, outcome);
    assert.equal(env.callsOf('npmVersions').length, 0);
  });
}

test('recordIssue: a null issue exits 2 as issue_unavailable even when the outcome is network', async (t) => {
  const env = await setup(t, {
    toolOverrides: { fetchIssue: async () => ({ outcome: 'network', issue: null }) },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, 'issue_unavailable', env);
  assert.equal(env.logs()[0].result, 'network');
});

test('recordIssue: when npm cannot be reached it exits 2 as npm_unavailable', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      npmVersions: async () => {
        throw new Error('offline');
      },
    },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, 'npm_unavailable', env);
  const logs = env.logs();
  assert.deepEqual(
    logs.map((l) => [l.step, l.result]),
    [
      ['fetch_issue', 'network'],
      ['npm_versions', 'error'],
    ],
  );
  assert.equal(env.callsOf('installVersion').length, 0);
});

test('recordIssue: a dropped candidate exits 2 as dropped:<reason>', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      pickCandidates: () => ({ candidates: [], dropped: [{ number: 929, reason: 'no_version_found' }] }),
    },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, 'dropped:no_version_found', env);
  const last = env.logs().at(-1);
  assert.equal(last.step, 'pick_candidates');
  assert.equal(last.result, 'dropped no_version_found');
  assert.equal(env.callsOf('installVersion').length, 0);
});

test('recordIssue: when the reported version fails to install it exits 2 as install_failed:<version>', async (t) => {
  for (const outcome of ['not_found', 'install_failed']) {
    const env = await setup(t, {
      toolOverrides: {
        installVersion: async ({ version }) => ({
          outcome: version === REPORTED ? outcome : 'installed',
          version,
          dir: path.join(os.tmpdir(), `dayjs-${version}`),
          reason: 'boom',
        }),
      },
    });
    const result = await recordIssue(env.input);
    assertExit2(result, `install_failed:${REPORTED}`, env);
    const installLog = env.logs().find((l) => l.step === 'install');
    assert.equal(installLog.result, `${REPORTED} ${outcome}`);
    assert.equal(env.callsOf('runRepro').length, 0);
    assert.equal(env.callsOf('checkTest').length, 0);
  }
});

test('recordIssue: when the latest version fails to install it exits 2 as install_failed:<latest>', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      installVersion: async ({ version }) => ({
        outcome: version === LATEST ? 'install_failed' : 'installed',
        version,
        dir: path.join(os.tmpdir(), `dayjs-${version}`),
        reason: 'boom',
      }),
    },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, `install_failed:${LATEST}`, env);
  const installLogs = env.logs().filter((l) => l.step === 'install');
  assert.deepEqual(
    installLogs.map((l) => l.result),
    [`${REPORTED} installed`, `${LATEST} install_failed`],
  );
  assert.equal(env.callsOf('checkTest').length, 0);
  assert.equal(env.callsOf('decideVerdict').length, 0);
});

test('recordIssue: a single install failure when reported and latest are the same version', async (t) => {
  const env = await setup(t, {
    inputOverrides: { reportedVersion: LATEST },
    toolOverrides: {
      installVersion: async ({ version }) => ({ outcome: 'not_found', version, dir: '', reason: 'gone' }),
    },
  });
  const result = await recordIssue(env.input);
  assertExit2(result, `install_failed:${LATEST}`, env);
  assert.equal(env.callsOf('installVersion').length, 1);
  assert.equal(env.logs().filter((l) => l.step === 'install').length, 1);
});

// ---------------------------------------------------------------------------
// recordIssue: the full path
// ---------------------------------------------------------------------------

test('recordIssue: happy path calls each tool with the contracted arguments', async (t) => {
  const env = await setup(t, { inputOverrides: { tz: 'Europe/London' } });
  const result = await recordIssue(env.input);
  const cacheDir = path.join(env.root, '.cache');
  const absoluteTestFile = path.resolve(env.root, TEST_FILE);

  assert.equal(result.exitCode, 0);
  assert.equal(result.verdict, 'still_broken');
  assert.equal(result.reason, 'fails on both versions');

  // tool order
  assert.deepEqual(
    env.calls.filter((c) => c.name !== 'appendLog').map((c) => c.name),
    [
      'fetchIssue',
      'npmVersions',
      'pickCandidates',
      'installVersion',
      'installVersion',
      'runRepro',
      'runRepro',
      'checkTest',
      'decideVerdict',
      'writeRecord',
    ],
  );

  // fetchIssue
  const [fetchArgs] = env.callsOf('fetchIssue');
  assert.equal(fetchArgs.number, 929);
  assert.equal(fetchArgs.token, 'test-token');
  assert.equal(fetchArgs.fetch, env.fakeFetch);
  assert.equal(fetchArgs.cacheDir, cacheDir);
  assert.equal(fetchArgs.now, env.now);

  // npmVersions
  const [npmArgs] = env.callsOf('npmVersions');
  assert.equal(npmArgs.fetch, env.fakeFetch);
  assert.equal(npmArgs.cacheDir, cacheDir);
  assert.equal(npmArgs.now, env.now);

  // pickCandidates
  const [pickArgs] = env.callsOf('pickCandidates');
  assert.deepEqual(pickArgs.issues, [ISSUE]);
  assert.equal(pickArgs.npm.latest, LATEST);

  // installVersion, reported first then latest
  assert.deepEqual(env.callsOf('installVersion'), [
    { version: REPORTED, cacheDir },
    { version: LATEST, cacheDir },
  ]);

  // runRepro, reported first then latest
  const runs = env.callsOf('runRepro');
  assert.deepEqual(runs, [
    {
      testFile: absoluteTestFile,
      versionDir: path.join(env.root, '.cache', `dayjs-${REPORTED}`),
      expectedVersion: REPORTED,
      tz: 'Europe/London',
    },
    {
      testFile: absoluteTestFile,
      versionDir: path.join(env.root, '.cache', `dayjs-${LATEST}`),
      expectedVersion: LATEST,
      tz: 'Europe/London',
    },
  ]);

  // checkTest: issue title + newline + body, assertions of the latest run
  const [checkArgs] = env.callsOf('checkTest');
  assert.equal(checkArgs.issueText, `${ISSUE.title}\n${ISSUE.body}`);
  assert.deepEqual(checkArgs.assertions, makeRun(LATEST, 'failed_assertion').assertions);
  assert.equal(checkArgs.source, PROOF_SOURCE, 'the test file text');

  // decideVerdict
  const [decideArgs] = env.callsOf('decideVerdict');
  assert.equal(decideArgs.reported.version, REPORTED);
  assert.equal(decideArgs.latest.version, LATEST);
  assert.equal(decideArgs.fixVersion, null);
  assert.equal(decideArgs.duplicateOf, null);
  assert.equal(decideArgs.attempt, 1);
  assert.equal(decideArgs.maxAttempts, 2);
});

test('recordIssue: every step appends exactly one log line with the contracted result', async (t) => {
  const env = await setup(t, { inputOverrides: { tz: 'Europe/London' } });
  await recordIssue(env.input);
  const logs = env.logs();

  for (const log of logs) {
    assert.equal(log.runsDir, path.join(env.root, 'runs'));
    assert.equal(log.nightId, 'night-test');
    assert.equal(log.issue, 929);
    assert.equal(log.now, env.now);
  }
  assert.deepEqual(
    logs.map((l) => [l.step, l.result]),
    [
      ['fetch_issue', 'network'],
      ['npm_versions', `latest ${LATEST}`],
      ['pick_candidates', `${REPORTED} from body`],
      ['install', `${REPORTED} installed`],
      ['install', `${LATEST} installed`],
      ['run_repro', `${REPORTED} failed_assertion failed_assertion on ${REPORTED} tz Europe/London offset 0`],
      ['run_repro', `${LATEST} failed_assertion failed_assertion on ${LATEST} tz Europe/London offset 0`],
      ['check_test', 'ok'],
      ['verdict', 'still_broken fails on both versions'],
      ['ledger', 'written'],
    ],
  );
});

test('recordIssue: logs are written before the ledger, in the order the steps ran', async (t) => {
  const env = await setup(t);
  await recordIssue(env.input);
  const names = env.calls.map((c) => c.name);
  assert.equal(names[0], 'fetchIssue');
  assert.equal(names[1], 'appendLog');
  assert.equal(names.at(-2), 'writeRecord');
  assert.equal(names.at(-1), 'appendLog');
  assert.equal(env.callsOf('appendLog').at(-1).step, 'ledger');
});

test('recordIssue: the ledger record has the contracted shape', async (t) => {
  const env = await setup(t, { inputOverrides: { tz: 'Europe/London' } });
  const result = await recordIssue(env.input);
  const [writeArgs] = env.callsOf('writeRecord');
  const reportedRun = makeRun(REPORTED, 'failed_assertion', { tz: 'Europe/London' });
  const latestRun = makeRun(LATEST, 'failed_assertion', { tz: 'Europe/London' });

  assert.equal(writeArgs.dir, path.join(env.root, 'runs', 'ledger', 'manual'));
  assert.equal(writeArgs.now, env.now);
  assert.deepEqual(writeArgs.record, {
    issue: 929,
    title: ISSUE.title,
    verdict: 'still_broken',
    reason: 'fails on both versions',
    proofFile: 'proofs/929.test.cjs',
    tz: 'Europe/London',
    versions: { reported: REPORTED, latest: LATEST, fix: null },
    runs: [runEntry(reportedRun), runEntry(latestRun)],
    costUsd: 0,
  });
  assert.deepEqual(result.record, {
    ...writeArgs.record,
    savedAt: '2026-12-19T01:02:03.000Z',
  });
});

test('recordIssue: the ledger folder is manual whatever nightId is', async (t) => {
  const env = await setup(t, { inputOverrides: { nightId: 'night-2026-12-21' } });
  await recordIssue(env.input);
  assert.deepEqual(env.callsOf('writeRecord').map((a) => a.dir), [path.join(env.root, 'runs', 'ledger', 'manual')]);
});

test('recordIssue: copies the test file to proofs/<issue>.test.cjs and overwrites an old copy', async (t) => {
  const env = await setup(t);
  const proof = path.join(env.root, 'proofs', '929.test.cjs');
  await mkdir(path.dirname(proof), { recursive: true });
  await writeFile(proof, 'old proof that must be replaced');
  await recordIssue(env.input);
  assert.equal(await readFile(proof, 'utf8'), PROOF_SOURCE);
});

test('recordIssue: creates the proofs folder when it does not exist', async (t) => {
  const env = await setup(t);
  assert.equal(await exists(path.join(env.root, 'proofs')), false);
  await recordIssue(env.input);
  assert.equal(await readFile(path.join(env.root, 'proofs', '929.test.cjs'), 'utf8'), PROOF_SOURCE);
});

test('recordIssue: prints a final line "#<issue> <verdict> (<reason>)"', async (t) => {
  const env = await setup(t);
  await recordIssue(env.input);
  assert.equal(env.printed.at(-1), '#929 still_broken (fails on both versions)');
});

test('recordIssue: an absolute test file path is used as given', async (t) => {
  const env = await setup(t);
  const absolute = path.join(env.root, TEST_FILE);
  const result = await recordIssue({ ...env.input, testFile: absolute });
  assert.equal(result.exitCode, 0);
  for (const args of env.callsOf('runRepro')) {
    assert.equal(args.testFile, absolute);
  }
  assert.equal(await readFile(path.join(env.root, 'proofs', '929.test.cjs'), 'utf8'), PROOF_SOURCE);
});

test('recordIssue: tz defaults to UTC', async (t) => {
  const env = await setup(t, { inputOverrides: { tz: undefined } });
  await recordIssue(env.input);
  for (const args of env.callsOf('runRepro')) assert.equal(args.tz, 'UTC');
  assert.equal(env.callsOf('writeRecord')[0].record.tz, 'UTC');
});

test('recordIssue: fetch outcomes cache and stale_cache are accepted', async (t) => {
  for (const outcome of ['cache', 'stale_cache']) {
    const env = await setup(t, {
      toolOverrides: { fetchIssue: async () => ({ outcome, issue: { ...ISSUE } }) },
    });
    const result = await recordIssue(env.input);
    assert.equal(result.exitCode, 0, outcome);
    assert.equal(env.logs()[0].step, 'fetch_issue');
    assert.equal(env.logs()[0].result, outcome);
  }
});

test('recordIssue: installer outcome cached is accepted', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      installVersion: async ({ version }) => ({
        outcome: 'cached',
        version,
        dir: path.join(os.tmpdir(), `dayjs-${version}`),
        reason: '',
      }),
    },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    env.logs().filter((l) => l.step === 'install').map((l) => l.result),
    [`${REPORTED} cached`, `${LATEST} cached`],
  );
});

test('recordIssue: nightId defaults to manual-<UTC date of now()>', async (t) => {
  const env = await setup(t, {
    inputOverrides: { nightId: undefined, now: () => Date.UTC(2026, 11, 31, 23, 59, 59) },
  });
  await recordIssue(env.input);
  const logs = env.logs();
  assert.ok(logs.length > 0);
  for (const log of logs) assert.equal(log.nightId, 'manual-2026-12-31');
});

test('recordIssue: nightId uses the UTC date, not the local one', async (t) => {
  const env = await setup(t, {
    inputOverrides: { nightId: undefined, now: () => Date.UTC(2027, 0, 1, 0, 0, 1) },
  });
  await recordIssue(env.input);
  for (const log of env.logs()) assert.equal(log.nightId, 'manual-2027-01-01');
});

test('recordIssue: --version override skips pick_candidates and is used as the reported version', async (t) => {
  const env = await setup(t, { inputOverrides: { reportedVersion: '1.9.0' } });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(env.callsOf('pickCandidates').length, 0);
  assert.equal(env.logs().some((l) => l.step === 'pick_candidates'), false);
  assert.deepEqual(
    env.callsOf('installVersion').map((a) => a.version),
    ['1.9.0', LATEST],
  );
  assert.deepEqual(
    env.callsOf('runRepro').map((a) => a.expectedVersion),
    ['1.9.0', LATEST],
  );
  assert.equal(env.callsOf('writeRecord')[0].record.versions.reported, '1.9.0');
});

test('recordIssue: when reported and latest are the same version it installs and runs once', async (t) => {
  const env = await setup(t, { inputOverrides: { reportedVersion: LATEST } });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(env.callsOf('installVersion').length, 1);
  assert.equal(env.callsOf('runRepro').length, 1);
  assert.equal(env.logs().filter((l) => l.step === 'install').length, 1);
  assert.equal(env.logs().filter((l) => l.step === 'run_repro').length, 1);

  const [decideArgs] = env.callsOf('decideVerdict');
  assert.equal(decideArgs.reported.version, LATEST);
  assert.deepEqual(decideArgs.reported, decideArgs.latest);

  const [writeArgs] = env.callsOf('writeRecord');
  assert.equal(writeArgs.record.runs.length, 1, 'one entry per distinct run');
  assert.equal(writeArgs.record.versions.reported, LATEST);
  assert.equal(writeArgs.record.versions.latest, LATEST);
});

test('recordIssue: a picked version equal to the latest also runs once', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      pickCandidates: () => ({
        candidates: [{ number: 929, title: ISSUE.title, reportedVersion: LATEST, versionSource: 'label' }],
        dropped: [],
      }),
    },
  });
  await recordIssue(env.input);
  assert.equal(env.callsOf('runRepro').length, 1);
  const pickLog = env.logs().find((l) => l.step === 'pick_candidates');
  assert.equal(pickLog.result, `${LATEST} from label`);
});

test('recordIssue: the latest run supplies the assertions to checkTest', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      runRepro: async ({ expectedVersion, tz }) =>
        makeRun(expectedVersion, 'failed_assertion', {
          tz,
          assertions: [{ method: 'toBe', expected: `only-from-${expectedVersion}` }],
        }),
    },
  });
  await recordIssue(env.input);
  const [checkArgs] = env.callsOf('checkTest');
  assert.deepEqual(checkArgs.assertions, [{ method: 'toBe', expected: `only-from-${LATEST}` }]);
});

test('recordIssue: crashed runs are logged, passed on to decideVerdict and recorded', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'crashed', [LATEST]: 'passed' },
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'passes on latest', final: true }),
    },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  const runLogs = env.logs().filter((l) => l.step === 'run_repro');
  assert.equal(runLogs[0].result, `${REPORTED} crashed crashed on ${REPORTED} tz UTC offset 0`);
  assert.equal(runLogs[1].result, `${LATEST} passed passed on ${LATEST} tz UTC offset 0`);
  const [decideArgs] = env.callsOf('decideVerdict');
  assert.equal(decideArgs.reported.outcome, 'crashed');
  assert.equal(decideArgs.latest.outcome, 'passed');
  const { runs } = env.callsOf('writeRecord')[0].record;
  assert.deepEqual(runs.map((r) => r.outcome), ['crashed', 'passed']);
});

test('recordIssue: tzOffsetMinutes and tz from the run are logged', async (t) => {
  const env = await setup(t, {
    inputOverrides: { tz: 'Asia/Kolkata' },
    toolOverrides: {
      runRepro: async ({ expectedVersion }) =>
        makeRun(expectedVersion, 'failed_assertion', { tz: 'Asia/Kolkata', tzOffsetMinutes: 330 }),
    },
  });
  await recordIssue(env.input);
  const runLogs = env.logs().filter((l) => l.step === 'run_repro');
  assert.ok(runLogs.every((l) => l.result.endsWith('tz Asia/Kolkata offset 330')));
  const { runs } = env.callsOf('writeRecord')[0].record;
  assert.ok(runs.every((r) => r.tz === 'Asia/Kolkata' && r.tzOffsetMinutes === 330));
});

// ---------------------------------------------------------------------------
// recordIssue: verdict handling
// ---------------------------------------------------------------------------

test('recordIssue: fixVersion and attempt are passed to decideVerdict and the record', async (t) => {
  const env = await setup(t, {
    inputOverrides: { fixVersion: '1.9.0', attempt: 2 },
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'fixed in 1.9.0', final: true }),
    },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.verdict, 'already_fixed');
  assert.equal(result.reason, 'fixed in 1.9.0');
  const [decideArgs] = env.callsOf('decideVerdict');
  assert.equal(decideArgs.fixVersion, '1.9.0');
  assert.equal(decideArgs.attempt, 2);
  assert.equal(decideArgs.maxAttempts, 2);
  assert.equal(decideArgs.duplicateOf, null);
  const [writeArgs] = env.callsOf('writeRecord');
  assert.equal(writeArgs.record.versions.fix, '1.9.0');
  assert.equal(writeArgs.record.verdict, 'already_fixed');
  assert.equal(env.printed.at(-1), '#929 already_fixed (fixed in 1.9.0)');
});

test('recordIssue: every final verdict exits 0', async (t) => {
  for (const verdict of ['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce']) {
    const env = await setup(t, {
      toolOverrides: { decideVerdict: () => ({ verdict, reason: `why ${verdict}`, final: true }) },
    });
    const result = await recordIssue(env.input);
    assert.equal(result.exitCode, 0, verdict);
    assert.equal(result.verdict, verdict);
    assert.equal(result.reason, `why ${verdict}`);
    assert.equal(env.callsOf('writeRecord')[0].record.verdict, verdict);
    assert.equal(env.callsOf('appendLog').find((l) => l.step === 'verdict').result, `${verdict} why ${verdict}`);
  }
});

test('recordIssue: a retry (final false) gives no verdict, exits 1 and still writes the ledger', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'retry', reason: 'passed on both, try again', final: false }),
    },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.verdict, null);
  assert.equal(result.reason, 'retry:passed on both, try again');

  const verdictLog = env.logs().find((l) => l.step === 'verdict');
  assert.ok(verdictLog.result.startsWith('retry '), verdictLog.result);
  assert.ok(verdictLog.result.includes('passed on both, try again'));

  const [writeArgs] = env.callsOf('writeRecord');
  assert.equal(writeArgs.record.verdict, null);
  assert.equal(writeArgs.record.reason, 'retry:passed on both, try again');
  assert.deepEqual(result.record, { ...writeArgs.record, savedAt: '2026-12-19T01:02:03.000Z' });
  assert.equal(env.logs().at(-1).step, 'ledger');
  assert.equal(await readFile(path.join(env.root, 'proofs', '929.test.cjs'), 'utf8'), PROOF_SOURCE);
  assert.equal(env.printed.at(-1), '#929 no verdict (retry:passed on both, try again)');
});

test('recordIssue: a failed checkTest gives no verdict, skips decideVerdict, exits 1 and still writes the ledger', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      checkTest: () => ({ ok: false, reasons: ['no_assertions', 'not_in_issue'], checked: [] }),
    },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.verdict, null);
  assert.equal(result.reason, 'check_test:no_assertions,not_in_issue');
  assert.equal(env.callsOf('decideVerdict').length, 0);

  const checkLog = env.logs().find((l) => l.step === 'check_test');
  assert.equal(checkLog.result, 'no_assertions,not_in_issue');

  const [writeArgs] = env.callsOf('writeRecord');
  assert.equal(writeArgs.record.verdict, null);
  assert.equal(writeArgs.record.reason, 'check_test:no_assertions,not_in_issue');
  assert.equal(writeArgs.record.proofFile, 'proofs/929.test.cjs');
  assert.deepEqual(result.record, { ...writeArgs.record, savedAt: '2026-12-19T01:02:03.000Z' });
  assert.equal(env.logs().at(-1).step, 'ledger');
  assert.equal(env.logs().at(-1).result, 'written');
  assert.equal(await readFile(path.join(env.root, 'proofs', '929.test.cjs'), 'utf8'), PROOF_SOURCE);
  assert.equal(env.printed.at(-1), '#929 no verdict (check_test:no_assertions,not_in_issue)');
});

test('recordIssue: a failed checkTest with one reason has no trailing separator', async (t) => {
  const env = await setup(t, {
    toolOverrides: { checkTest: () => ({ ok: false, reasons: ['no_assertions'], checked: [] }) },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.reason, 'check_test:no_assertions');
  assert.equal(env.logs().find((l) => l.step === 'check_test').result, 'no_assertions');
});

const MISSING_PLUGIN = { ok: false, reasons: ['missing_plugin:customParseFormat'] };

test('recordIssue: check_test asks checkFormatPlugin (with the test file text) and checkTest, once each', async (t) => {
  const env = await setup(t, { toolOverrides: { checkFormatPlugin: () => ({ ok: true, reasons: [] }) } });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(env.callsOf('checkFormatPlugin'), [PROOF_SOURCE]);
  assert.equal(env.callsOf('checkTest').length, 1);
  assert.equal(env.logs().find((l) => l.step === 'check_test').result, 'ok');
});

test('recordIssue: a missing customParseFormat gives no verdict, even when checkTest is ok', async (t) => {
  const env = await setup(t, { toolOverrides: { checkFormatPlugin: () => MISSING_PLUGIN } });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.verdict, null);
  assert.equal(result.reason, 'check_test:missing_plugin:customParseFormat');
  assert.equal(env.callsOf('decideVerdict').length, 0);
  assert.equal(env.logs().find((l) => l.step === 'check_test').result, 'missing_plugin:customParseFormat');
  assert.equal(env.callsOf('writeRecord')[0].record.reason, 'check_test:missing_plugin:customParseFormat');
});

test('recordIssue: the plugin reason comes before checkTest\'s reasons', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      checkFormatPlugin: () => MISSING_PLUGIN,
      checkTest: () => ({ ok: false, reasons: ['no_expected_from_issue'], checked: [], notFound: [] }),
    },
  });
  const result = await recordIssue(env.input);
  assert.equal(result.reason, 'check_test:missing_plugin:customParseFormat,no_expected_from_issue');
  assert.equal(env.logs().find((l) => l.step === 'check_test').result, 'missing_plugin:customParseFormat,no_expected_from_issue');
});

test('recordIssue: a test that parses with a format and loads no plugin is weak (real checkFormatPlugin)', async (t) => {
  const source = "const test = require('node:test');\nconst dayjs = require('dayjs');\ntest('x', () => { dayjs('230701', 'YYMMDD'); });\n";
  const env = await setupWithProofSource(t, source);
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.reason, 'check_test:missing_plugin:customParseFormat');
});

test('recordIssue: an asserted false counts when its input is in the issue (real checkTest gets the source)', async (t) => {
  for (const [input, exitCode, reason] of [
    ['2020-02-30', 0, 'fails on both versions'],
    ['1999-01-01', 1, 'check_test:expected_not_in_issue,no_expected_from_issue'],
  ]) {
    const env = await setup(t, {
      toolOverrides: {
        runRepro: ({ expectedVersion, tz }) => makeRun(expectedVersion, 'failed_assertion', {
          tz,
          assertions: [{ method: 'equal', expected: false, line: 3, column: 8 }],
        }),
      },
    });
    delete env.input.tools.checkTest;
    await writeFile(
      path.join(env.root, TEST_FILE),
      `const assert = require('node:assert/strict');\nconst dayjs = require('dayjs');\nassert.equal(dayjs('${input}').isValid(), false);\n`,
    );
    const result = await recordIssue(env.input);
    assert.equal(result.reason, reason, input);
    assert.equal(result.exitCode, exitCode, input);
  }
});

test('recordIssue: values not in the issue are counted in the check_test log, and the verdict still comes', async (t) => {
  const env = await setup(t, { toolOverrides: { checkTest: () => ({ ok: true, reasons: [], checked: [], notFound: [31, 'x'] }) } });
  const result = await recordIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.verdict, 'still_broken');
  assert.equal(env.logs().find((l) => l.step === 'check_test').result, 'ok, 2 not in the issue');
});

test('recordIssue: the injected print receives output, not console.log', async (t) => {
  const env = await setup(t);
  await recordIssue(env.input);
  assert.ok(env.printed.length >= 1);
  assert.ok(env.printed.every((line) => typeof line === 'string'));
});
