import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProveArgs, proveIssue } from '../../src/cli/prove.js';

const fixtureDir = fileURLToPath(new URL('../fixtures/cli/', import.meta.url));
const PROOF_SOURCE = await readFile(path.join(fixtureDir, 'proof-929.cjs'), 'utf8');

const NOW = Date.UTC(2026, 11, 19, 1, 2, 3);
const REPORTED = '1.8.28';
const LATEST = '1.11.19';
const FIX = '1.9.0';
const TITLE = 'customParseFormat strict mode bug';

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
    failures: [],
    assertions: [{ method: 'toBe', expected: 'x' }],
    durationMs: 5,
    stderrTail: '',
    ...extra,
  };
}

function makeRecord(overrides = {}) {
  return {
    issue: 929,
    title: TITLE,
    verdict: 'still_broken',
    reason: 'fails on both versions',
    proofFile: 'proofs/929.test.cjs',
    tz: 'Europe/London',
    versions: { reported: REPORTED, latest: LATEST, fix: null },
    runs: [],
    costUsd: 0,
    ...overrides,
  };
}

/**
 * Temp root (name has spaces) with the saved proof in place and fake tools that record calls.
 * `runOutcomes` maps version → runRepro outcome (default failed_assertion).
 */
async function setup(t, { record = makeRecord(), runOutcomes = {}, toolOverrides = {}, withProof = true, inputOverrides = {} } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'still broken prove-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (withProof) {
    await mkdir(path.join(root, 'proofs'), { recursive: true });
    await writeFile(path.join(root, 'proofs', '929.test.cjs'), PROOF_SOURCE);
  }

  const calls = [];
  const printed = [];
  const fakeFetch = () => {
    throw new Error('the network must not be used');
  };
  const track = (name, args) => calls.push({ name, args });

  const tools = {
    newestRecord: async (args) => {
      track('newestRecord', args);
      return record;
    },
    readRecord: async (args) => {
      track('readRecord', args);
      return record;
    },
    npmVersions: async (args) => {
      track('npmVersions', args);
      return { outcome: 'network', latest: LATEST, versions: [REPORTED, FIX, LATEST], time: {} };
    },
    installVersion: async (args) => {
      track('installVersion', args);
      return {
        outcome: 'installed',
        version: args.version,
        dir: path.join(root, '.cache', `dayjs-${args.version}`),
        reason: '',
      };
    },
    runRepro: async (args) => {
      track('runRepro', args);
      return makeRun(args.expectedVersion, runOutcomes[args.expectedVersion] ?? 'failed_assertion', {
        tz: args.tz,
      });
    },
    decideVerdict: (args) => {
      track('decideVerdict', args);
      return { verdict: 'still_broken', reason: 'fails on both versions', final: true };
    },
    ...toolOverrides,
  };

  const now = () => NOW;
  const input = {
    issue: 929,
    root,
    fetch: fakeFetch,
    now,
    print: (line) => printed.push(line),
    tools,
    ...inputOverrides,
  };
  const callsOf = (name) => calls.filter((c) => c.name === name).map((c) => c.args);
  return { root, calls, printed, tools, input, now, fakeFetch, callsOf };
}

function runLine(version, outcome, tz, offset) {
  return `${version.padEnd(8)}  ${outcome.padEnd(16)}  TZ ${tz} (offset ${offset})`;
}

function errorLines(printed) {
  return printed.filter((line) => line.startsWith('error: '));
}

function assertExit2(result, reason, env, recorded = null) {
  assert.equal(result.exitCode, 2);
  assert.equal(result.reason, reason);
  assert.equal(result.verdict, null);
  assert.equal(result.recorded, recorded);
  assert.equal(result.match, false);
  const errors = errorLines(env.printed);
  assert.equal(errors.length, 1, `exactly one error line, got ${JSON.stringify(env.printed)}`);
  assert.ok(errors[0].includes(reason), errors[0]);
}

// ---------------------------------------------------------------------------
// parseProveArgs
// ---------------------------------------------------------------------------

test('parseProveArgs: a positive integer in digits is accepted', () => {
  assert.deepEqual(parseProveArgs(['929']), { ok: true, options: { issue: 929, nightId: null } });
  assert.deepEqual(parseProveArgs(['1']), { ok: true, options: { issue: 1, nightId: null } });
});

test('parseProveArgs: --night-id may come before or after the issue, and manual is a night id', () => {
  const expected = { ok: true, options: { issue: 929, nightId: 'night-2026-12-20' } };
  assert.deepEqual(parseProveArgs(['929', '--night-id', 'night-2026-12-20']), expected);
  assert.deepEqual(parseProveArgs(['--night-id', 'night-2026-12-20', '929']), expected);
  assert.deepEqual(parseProveArgs(['929', '--night-id', 'manual']), { ok: true, options: { issue: 929, nightId: 'manual' } });
});

test('parseProveArgs: a --night-id without a value or with an invalid one, or without exactly one issue, is an error', () => {
  for (const argv of [
    ['929', '--night-id'],
    ['--night-id'],
    ['929', '--night-id', ''],
    ['929', '--night-id', 'a/b'],
    ['929', '--night-id', '..'],
    ['929', '--night-id', 'x'.repeat(65)],
    ['--night-id', 'night-2026-12-20'],
    ['929', '930', '--night-id', 'night-2026-12-20'],
    ['929', '--verbose', '--night-id', 'night-2026-12-20'],
    ['0', '--night-id', 'night-2026-12-20'],
  ]) {
    const result = parseProveArgs(argv);
    assert.equal(result.ok, false, JSON.stringify(argv));
    assert.ok(typeof result.error === 'string' && result.error.length > 0, JSON.stringify(argv));
  }
});

test('parseProveArgs: anything other than exactly one argument is an error', () => {
  for (const argv of [[], ['929', '930'], ['929', '--tz', 'UTC']]) {
    const result = parseProveArgs(argv);
    assert.equal(result.ok, false, JSON.stringify(argv));
    assert.ok(result.error.length > 0);
  }
});

test('parseProveArgs: a non-integer, zero or negative issue is an error', () => {
  for (const bad of ['0', '-1', '9.5', 'abc', '1e3', '', '+5', '--help']) {
    const result = parseProveArgs([bad]);
    assert.equal(result.ok, false, `${JSON.stringify(bad)} must be rejected`);
    assert.equal(typeof result.error, 'string');
    assert.ok(result.error.length > 0);
  }
});

// ---------------------------------------------------------------------------
// proveIssue: exit code 2
// ---------------------------------------------------------------------------

test('proveIssue: no ledger record exits 2 as no_record', async (t) => {
  const env = await setup(t, {
    toolOverrides: { newestRecord: async () => null },
  });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_record', env, null);
  assert.equal(env.callsOf('npmVersions').length, 0);
  assert.equal(env.callsOf('runRepro').length, 0);
});

test('proveIssue: a night without a record of the issue exits 2 as no_record, whatever other nights hold', async (t) => {
  const env = await setup(t, { inputOverrides: { nightId: 'trial-1' }, toolOverrides: { readRecord: async () => null } });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_record', env, null);
  assert.equal(env.callsOf('newestRecord').length, 0);
  assert.equal(env.callsOf('npmVersions').length, 0);
});

test('proveIssue: no_record also works with the real newestRecord on an empty ledger', async (t) => {
  const env = await setup(t, { inputOverrides: { tools: undefined } });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_record', env, null);
});

test('proveIssue: with the real ledger, the newest record is proved, or the given night\'s', async (t) => {
  const nights = {
    'night-2026-12-20': { verdict: 'still_broken', decidedAt: '2026-12-20T01:00:00.000Z' },
    'trial-2026-12-21': { verdict: 'could_not_reproduce', decidedAt: '2026-12-21T01:00:00.000Z' },
    manual: { verdict: 'duplicate', decidedAt: '2026-12-19T01:00:00.000Z' },
  };
  for (const [nightId, recorded] of [
    [undefined, 'could_not_reproduce'],
    [null, 'could_not_reproduce'],
    ['night-2026-12-20', 'still_broken'],
    ['trial-2026-12-21', 'could_not_reproduce'],
    ['manual', 'duplicate'],
    ['night-none', null],
  ]) {
    const env = await setup(t, { inputOverrides: { nightId } });
    delete env.tools.readRecord;
    delete env.tools.newestRecord;
    for (const [night, extra] of Object.entries(nights)) {
      const dir = path.join(env.root, 'runs', 'ledger', night);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, '929.json'), JSON.stringify(makeRecord(extra)));
    }
    const result = await proveIssue(env.input);
    assert.equal(result.recorded, recorded, String(nightId));
    assert.equal(result.reason === 'no_record', recorded === null, String(nightId));
    assert.equal(result.match, recorded === 'still_broken', String(nightId));
  }
});

test('proveIssue: without a night, newestRecord is asked for the issue in <root>/runs/ledger', async (t) => {
  const env = await setup(t);
  await proveIssue(env.input);
  const [args] = env.callsOf('newestRecord');
  assert.equal(env.callsOf('newestRecord').length, 1);
  assert.equal(args.ledgerRoot, path.join(env.root, 'runs', 'ledger'));
  assert.equal(args.issue, 929);
  assert.equal(args.verdict ?? null, null, 'no verdict filter');
  assert.equal(env.callsOf('readRecord').length, 0);
});

test('proveIssue: with a night, readRecord is asked for the issue in <root>/runs/ledger/<nightId>', async (t) => {
  const env = await setup(t, { inputOverrides: { nightId: 'night-2026-12-20' } });
  await proveIssue(env.input);
  assert.deepEqual(env.callsOf('readRecord'), [{ dir: path.join(env.root, 'runs', 'ledger', 'night-2026-12-20'), issue: 929 }]);
  assert.equal(env.callsOf('newestRecord').length, 0);
});

test('proveIssue: a record with a null verdict exits 2 as no_verdict', async (t) => {
  const env = await setup(t, {
    record: makeRecord({ verdict: null, reason: 'retry:passed on both' }),
  });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_verdict', env, null);
  assert.equal(env.callsOf('npmVersions').length, 0);
});

test('proveIssue: a null proofFile exits 2 as no_proof', async (t) => {
  const env = await setup(t, { record: makeRecord({ proofFile: null }) });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_proof', env, 'still_broken');
  assert.equal(env.callsOf('runRepro').length, 0);
});

test('proveIssue: a proofFile that is missing on disk exits 2 as no_proof', async (t) => {
  const env = await setup(t, { withProof: false });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_proof', env, 'still_broken');
  assert.equal(env.callsOf('npmVersions').length, 0);
  assert.equal(env.callsOf('installVersion').length, 0);
});

test('proveIssue: a null reported version exits 2 as no_reported_version', async (t) => {
  const env = await setup(t, {
    record: makeRecord({ versions: { reported: null, latest: LATEST, fix: null } }),
  });
  const result = await proveIssue(env.input);
  assertExit2(result, 'no_reported_version', env, 'still_broken');
  assert.equal(env.callsOf('npmVersions').length, 0);
});

test('proveIssue: checks run in order no_verdict, then no_proof, then no_reported_version', async (t) => {
  const noVerdictAndNoProof = await setup(t, {
    record: makeRecord({ verdict: null, proofFile: null }),
  });
  assert.equal((await proveIssue(noVerdictAndNoProof.input)).reason, 'no_verdict');

  const noProofAndNoVersion = await setup(t, {
    record: makeRecord({ proofFile: null, versions: { reported: null, latest: LATEST, fix: null } }),
  });
  assert.equal((await proveIssue(noProofAndNoVersion.input)).reason, 'no_proof');
});

// The default checkProofSource is the real, pure one: setup() does not inject it, and the fixture proof passes it.

async function setupWithProofSource(t, source, options = {}) {
  const env = await setup(t, options);
  await writeFile(path.join(env.root, 'proofs', '929.test.cjs'), source);
  return env;
}

function assertNothingInstalledOrRun(env) {
  for (const name of ['npmVersions', 'installVersion', 'runRepro', 'decideVerdict']) {
    assert.equal(env.callsOf(name).length, 0, `${name} must not be called for an unsafe proof`);
  }
}

test('proveIssue: a proof that requires a module outside the allow-list exits 2 as unsafe_proof (real checkProofSource)', async (t) => {
  const env = await setupWithProofSource(t, "const fs = require('fs');\nfs.readFileSync('x');\n");
  const result = await proveIssue(env.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed', env, 'still_broken');
  assertNothingInstalledOrRun(env);
});

test('proveIssue: a proof that contains the result marker exits 2 as unsafe_proof (real checkProofSource)', async (t) => {
  const env = await setupWithProofSource(
    t,
    "const test = require('node:test');\ntest('t', () => { console.log('@@STILL_BROKEN_REPRO@@{}'); });\n",
  );
  const result = await proveIssue(env.input);
  assertExit2(result, 'unsafe_proof:marker_in_source', env, 'still_broken');
  assertNothingInstalledOrRun(env);
});

test('proveIssue: a proof that uses process in code exits 2 as unsafe_proof (real checkProofSource)', async (t) => {
  const env = await setupWithProofSource(
    t,
    "const test = require('node:test');\ntest('t', () => { process.on('exit', () => {}); });\n",
  );
  const result = await proveIssue(env.input);
  assertExit2(result, 'unsafe_proof:forbidden_identifier', env, 'still_broken');
  assertNothingInstalledOrRun(env);
});

test('proveIssue: several unsafe reasons are joined with commas, in checkProofSource order', async (t) => {
  const env = await setupWithProofSource(t, "const fs = require('fs');\nconsole.log('@@STILL_BROKEN_REPRO@@');\n");
  const result = await proveIssue(env.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed,marker_in_source', env, 'still_broken');
  assertNothingInstalledOrRun(env);
});

test('proveIssue: an allowed dayjs plugin require passes the real screen and the proof is run', async (t) => {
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
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(env.callsOf('runRepro').length, 2);
});

test('proveIssue: checkProofSource gets the proof file text as UTF-8, and runs after readRecord', async (t) => {
  const source = "const assert = require('node:assert/strict');\n// caf\u00e9 \u2713\nassert.equal(1, 1);\n";
  const env = await setupWithProofSource(t, source, {
    toolOverrides: {
      checkProofSource: (text) => {
        env.seen = text;
        return { ok: true, reasons: [] };
      },
    },
  });
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(env.seen, source);
});

test('proveIssue: an injected checkProofSource that is not ok exits 2 as unsafe_proof:<reasons> and runs nothing', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      checkProofSource: () => ({ ok: false, reasons: ['forbidden_identifier', 'import_not_allowed'] }),
    },
  });
  const result = await proveIssue(env.input);
  assertExit2(result, 'unsafe_proof:forbidden_identifier,import_not_allowed', env, 'still_broken');
  assertNothingInstalledOrRun(env);
});

test('proveIssue: the unsafe_proof recorded verdict is the record verdict, e.g. already_fixed', async (t) => {
  const env = await setupWithProofSource(t, "require('fs');\n", {
    record: makeRecord({ verdict: 'already_fixed', versions: { reported: REPORTED, latest: LATEST, fix: FIX } }),
  });
  const result = await proveIssue(env.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed', env, 'already_fixed');
  assertNothingInstalledOrRun(env);
});

test('proveIssue: no_proof is checked before unsafe_proof, and unsafe_proof before no_reported_version', async (t) => {
  const injected = { checkProofSource: () => ({ ok: false, reasons: ['require_not_allowed'] }) };

  const noProof = await setup(t, { record: makeRecord({ proofFile: null }), toolOverrides: injected });
  assert.equal((await proveIssue(noProof.input)).reason, 'no_proof');
  assert.equal(noProof.callsOf('checkProofSource').length, 0);

  const missingFile = await setup(t, { withProof: false, toolOverrides: injected });
  assert.equal((await proveIssue(missingFile.input)).reason, 'no_proof');

  const noVerdict = await setup(t, { record: makeRecord({ verdict: null }), toolOverrides: injected });
  assert.equal((await proveIssue(noVerdict.input)).reason, 'no_verdict');

  const unsafeAndNoVersion = await setup(t, {
    record: makeRecord({ versions: { reported: null, latest: LATEST, fix: null } }),
    toolOverrides: injected,
  });
  const result = await proveIssue(unsafeAndNoVersion.input);
  assertExit2(result, 'unsafe_proof:require_not_allowed', unsafeAndNoVersion, 'still_broken');
});

test('proveIssue: when npm cannot be reached it exits 2 as npm_unavailable', async (t) => {
  const env = await setup(t, {
    toolOverrides: {
      npmVersions: async () => {
        throw new Error('offline');
      },
    },
  });
  const result = await proveIssue(env.input);
  assertExit2(result, 'npm_unavailable', env, 'still_broken');
  assert.equal(env.callsOf('installVersion').length, 0);
  assert.equal(env.callsOf('runRepro').length, 0);
});

for (const outcome of ['not_found', 'install_failed']) {
  test(`proveIssue: reported version install outcome ${outcome} exits 2 as install_failed:<version>`, async (t) => {
    const env = await setup(t, {
      toolOverrides: {
        installVersion: async ({ version }) => ({ outcome, version, dir: '', reason: 'boom' }),
      },
    });
    const result = await proveIssue(env.input);
    assertExit2(result, `install_failed:${REPORTED}`, env, 'still_broken');
    assert.equal(env.callsOf('runRepro').length, 0);
    assert.equal(env.callsOf('decideVerdict').length, 0);
  });
}

test('proveIssue: a failed install of the latest version exits 2 as install_failed:<latest>', async (t) => {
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
  const result = await proveIssue(env.input);
  assertExit2(result, `install_failed:${LATEST}`, env, 'still_broken');
  assert.equal(env.callsOf('decideVerdict').length, 0);
});

test('proveIssue: a failed install of the fix version exits 2 as install_failed:<fix>', async (t) => {
  const env = await setup(t, {
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: FIX },
    }),
    toolOverrides: {
      installVersion: async ({ version }) => ({
        outcome: version === FIX ? 'not_found' : 'installed',
        version,
        dir: path.join(os.tmpdir(), `dayjs-${version}`),
        reason: 'gone',
      }),
    },
  });
  const result = await proveIssue(env.input);
  assertExit2(result, `install_failed:${FIX}`, env, 'already_fixed');
  assert.equal(env.callsOf('decideVerdict').length, 0);
});

// ---------------------------------------------------------------------------
// proveIssue: exit codes 0 and 1
// ---------------------------------------------------------------------------

test('proveIssue: the contract example matches and prints the contracted lines', async (t) => {
  const env = await setup(t);
  const result = await proveIssue(env.input);
  assert.deepEqual(result, {
    exitCode: 0,
    reason: 'match',
    verdict: 'still_broken',
    recorded: 'still_broken',
    match: true,
  });
  assert.deepEqual(env.printed, [
    '#929 customParseFormat strict mode bug',
    '1.8.28    failed_assertion  TZ Europe/London (offset 0)',
    '1.11.19   failed_assertion  TZ Europe/London (offset 0)',
    'verdict still_broken, recorded still_broken: MATCH',
  ]);
});

test('proveIssue: a proofFile under runs/proofs/<night> finds the proof there', async (t) => {
  const env = await setup(t, {
    withProof: false,
    record: makeRecord({ proofFile: 'runs/proofs/night-2026-12-20/929.test.cjs' }),
  });
  await mkdir(path.join(env.root, 'runs', 'proofs', 'night-2026-12-20'), { recursive: true });
  await writeFile(path.join(env.root, 'runs', 'proofs', 'night-2026-12-20', '929.test.cjs'), PROOF_SOURCE);
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'match');
  const proofs = env.callsOf('runRepro').map((a) => path.resolve(String(a.proofFile ?? a.file ?? a.testFile ?? '')));
  assert.ok(proofs.length >= 1);
});

test('proveIssue: an older record with proofs/<issue>.test.cjs still works', async (t) => {
  const env = await setup(t, { record: makeRecord({ proofFile: 'proofs/929.test.cjs' }) });
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'match');
});

test('proveIssue: a runs/proofs record whose file is missing exits 2 as no_proof', async (t) => {
  const env = await setup(t, { record: makeRecord({ proofFile: 'runs/proofs/night-2026-12-20/929.test.cjs' }) });
  assertExit2(await proveIssue(env.input), 'no_proof', env, 'still_broken');
});

test('proveIssue: calls each tool with the contracted arguments', async (t) => {
  const env = await setup(t);
  await proveIssue(env.input);
  const cacheDir = path.join(env.root, '.cache');
  const proof = path.resolve(env.root, 'proofs', '929.test.cjs');

  const [npmArgs] = env.callsOf('npmVersions');
  assert.equal(npmArgs.fetch, env.fakeFetch);
  assert.equal(npmArgs.cacheDir, cacheDir);
  assert.equal(npmArgs.now, env.now);

  assert.deepEqual(env.callsOf('installVersion'), [
    { version: REPORTED, cacheDir },
    { version: LATEST, cacheDir },
  ]);
  assert.deepEqual(env.callsOf('runRepro'), [
    {
      testFile: proof,
      versionDir: path.join(cacheDir, `dayjs-${REPORTED}`),
      expectedVersion: REPORTED,
      tz: 'Europe/London',
    },
    {
      testFile: proof,
      versionDir: path.join(cacheDir, `dayjs-${LATEST}`),
      expectedVersion: LATEST,
      tz: 'Europe/London',
    },
  ]);

  const [decideArgs] = env.callsOf('decideVerdict');
  assert.equal(decideArgs.reported.version, REPORTED);
  assert.equal(decideArgs.latest.version, LATEST);
  assert.equal(decideArgs.fixVersion, null);
  assert.equal(decideArgs.duplicateOf, null);
  assert.equal(decideArgs.attempt, 2);
  assert.equal(decideArgs.maxAttempts, 2);
});

test('proveIssue: tz defaults to UTC when the record has none', async (t) => {
  for (const tz of [undefined, null]) {
    const record = makeRecord();
    if (tz === undefined) delete record.tz;
    else record.tz = tz;
    const env = await setup(t, { record });
    await proveIssue(env.input);
    for (const args of env.callsOf('runRepro')) assert.equal(args.tz, 'UTC');
  }
});

test('proveIssue: duplicateOf from the record is passed to decideVerdict', async (t) => {
  const seen = [];
  const env = await setup(t, {
    record: makeRecord({ verdict: 'duplicate', duplicateOf: 123 }),
    toolOverrides: {
      decideVerdict: (args) => {
        seen.push(args);
        return { verdict: 'duplicate', reason: 'same as #123', final: true };
      },
    },
  });
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(result.verdict, 'duplicate');
  assert.equal(seen[0].duplicateOf, 123);
  assert.equal(seen[0].attempt, 2);
  assert.equal(seen[0].maxAttempts, 2);
});

test('proveIssue: only the verdict from decideVerdict is used, and the printed lines name it', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'failed_assertion', [LATEST]: 'passed' },
    record: makeRecord({ verdict: 'already_fixed', versions: { reported: REPORTED, latest: LATEST, fix: null } }),
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'passes on latest', final: false }),
    },
  });
  const result = await proveIssue(env.input);
  assert.equal(result.verdict, 'already_fixed');
  assert.equal(result.match, true);
  assert.equal(env.printed.at(-1), 'verdict already_fixed, recorded already_fixed: MATCH');
});

test('proveIssue: a verdict that differs from the record is a MISMATCH and exits 1', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'crashed', [LATEST]: 'crashed' },
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'could_not_reproduce', reason: 'crashed twice', final: true }),
    },
  });
  const result = await proveIssue(env.input);
  assert.deepEqual(result, {
    exitCode: 1,
    reason: 'mismatch',
    verdict: 'could_not_reproduce',
    recorded: 'still_broken',
    match: false,
  });
  assert.deepEqual(env.printed, [
    `#929 ${TITLE}`,
    runLine(REPORTED, 'crashed', 'Europe/London', 0),
    runLine(LATEST, 'crashed', 'Europe/London', 0),
    'verdict could_not_reproduce, recorded still_broken: MISMATCH',
  ]);
});

test('proveIssue: when reported and latest are the same version it installs, runs and prints once', async (t) => {
  const env = await setup(t, {
    record: makeRecord({ versions: { reported: LATEST, latest: LATEST, fix: null } }),
  });
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 0);
  assert.equal(env.callsOf('installVersion').length, 1);
  assert.equal(env.callsOf('runRepro').length, 1);
  assert.deepEqual(env.printed, [
    `#929 ${TITLE}`,
    runLine(LATEST, 'failed_assertion', 'Europe/London', 0),
    'verdict still_broken, recorded still_broken: MATCH',
  ]);
  const [decideArgs] = env.callsOf('decideVerdict');
  assert.deepEqual(decideArgs.reported, decideArgs.latest);
});

test('proveIssue: the latest version comes from npm today, not from the record', async (t) => {
  const env = await setup(t, {
    record: makeRecord({ versions: { reported: REPORTED, latest: '1.10.0', fix: null } }),
  });
  await proveIssue(env.input);
  assert.deepEqual(
    env.callsOf('runRepro').map((a) => a.expectedVersion),
    [REPORTED, LATEST],
  );
});

test('proveIssue: already_fixed also runs the fix version, after reported and latest', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'failed_assertion', [FIX]: 'passed', [LATEST]: 'passed' },
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: FIX },
    }),
    toolOverrides: {
      decideVerdict: (args) => {
        env.decideArgs = args;
        return { verdict: 'already_fixed', reason: 'fixed in 1.9.0', final: true };
      },
    },
  });
  const result = await proveIssue(env.input);
  assert.deepEqual(result, {
    exitCode: 0,
    reason: 'match',
    verdict: 'already_fixed',
    recorded: 'already_fixed',
    match: true,
  });
  assert.deepEqual(
    env.callsOf('installVersion').map((a) => a.version),
    [REPORTED, LATEST, FIX],
  );
  assert.deepEqual(
    env.callsOf('runRepro').map((a) => a.expectedVersion),
    [REPORTED, LATEST, FIX],
  );
  assert.equal(env.decideArgs.fixVersion, FIX);
  assert.equal(env.decideArgs.reported.version, REPORTED);
  assert.equal(env.decideArgs.latest.version, LATEST);
  assert.deepEqual(env.printed, [
    `#929 ${TITLE}`,
    runLine(REPORTED, 'failed_assertion', 'Europe/London', 0),
    runLine(LATEST, 'passed', 'Europe/London', 0),
    runLine(FIX, 'passed', 'Europe/London', 0),
    'verdict already_fixed, recorded already_fixed: MATCH',
  ]);
});

test('proveIssue: already_fixed whose fix version does not pass is a mismatch with reason fix_version_fails', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'failed_assertion', [FIX]: 'failed_assertion', [LATEST]: 'passed' },
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: FIX },
    }),
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'fixed in 1.9.0', final: true }),
    },
  });
  const result = await proveIssue(env.input);
  assert.deepEqual(result, {
    exitCode: 1,
    reason: 'fix_version_fails',
    verdict: 'already_fixed',
    recorded: 'already_fixed',
    match: false,
  });
  assert.equal(env.printed.at(-1), 'verdict already_fixed, recorded already_fixed: MISMATCH');
});

test('proveIssue: a fix version that crashes also fails the already_fixed check', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'failed_assertion', [FIX]: 'crashed', [LATEST]: 'passed' },
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: FIX },
    }),
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'fixed in 1.9.0', final: true }),
    },
  });
  const result = await proveIssue(env.input);
  assert.equal(result.match, false);
  assert.equal(result.reason, 'fix_version_fails');
  assert.equal(result.exitCode, 1);
});

test('proveIssue: already_fixed with a different verdict from decideVerdict is a plain mismatch', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'failed_assertion', [FIX]: 'passed', [LATEST]: 'failed_assertion' },
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: FIX },
    }),
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'still_broken', reason: 'fails on latest', final: true }),
    },
  });
  const result = await proveIssue(env.input);
  assert.equal(result.exitCode, 1);
  assert.equal(result.match, false);
  assert.equal(result.reason, 'mismatch');
  assert.equal(result.verdict, 'still_broken');
  assert.equal(result.recorded, 'already_fixed');
  assert.equal(env.printed.at(-1), 'verdict still_broken, recorded already_fixed: MISMATCH');
});

test('proveIssue: the fix version is not run again when it equals the reported version', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'passed', [LATEST]: 'passed' },
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: REPORTED },
    }),
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'fixed', final: true }),
    },
  });
  const result = await proveIssue(env.input);
  assert.equal(env.callsOf('runRepro').length, 2);
  assert.equal(env.callsOf('installVersion').length, 2);
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'match');
});

test('proveIssue: the fix version is not run again when it equals the latest version', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'failed_assertion', [LATEST]: 'passed' },
    record: makeRecord({
      verdict: 'already_fixed',
      versions: { reported: REPORTED, latest: LATEST, fix: LATEST },
    }),
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'already_fixed', reason: 'fixed', final: true }),
    },
  });
  const result = await proveIssue(env.input);
  assert.deepEqual(
    env.callsOf('runRepro').map((a) => a.expectedVersion),
    [REPORTED, LATEST],
  );
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'match');
});

test('proveIssue: the fix version is only run for an already_fixed record', async (t) => {
  const env = await setup(t, {
    record: makeRecord({
      verdict: 'still_broken',
      versions: { reported: REPORTED, latest: LATEST, fix: FIX },
    }),
  });
  const result = await proveIssue(env.input);
  assert.deepEqual(
    env.callsOf('runRepro').map((a) => a.expectedVersion),
    [REPORTED, LATEST],
  );
  assert.equal(env.callsOf('installVersion').length, 2);
  assert.equal(result.exitCode, 0);
  // fixVersion is still handed to decideVerdict from the record
  assert.equal(env.callsOf('decideVerdict')[0].fixVersion, FIX);
});

test('proveIssue: the offset in each printed run line comes from the run', async (t) => {
  const env = await setup(t, {
    record: makeRecord({ tz: 'Asia/Kolkata' }),
    toolOverrides: {
      runRepro: async ({ expectedVersion }) =>
        makeRun(expectedVersion, 'failed_assertion', { tz: 'Asia/Kolkata', tzOffsetMinutes: 330 }),
    },
  });
  await proveIssue(env.input);
  assert.deepEqual(env.printed.slice(1, 3), [
    runLine(REPORTED, 'failed_assertion', 'Asia/Kolkata', 330),
    runLine(LATEST, 'failed_assertion', 'Asia/Kolkata', 330),
  ]);
});

test('proveIssue: version is padded to 8 and outcome to 16 characters', async (t) => {
  const env = await setup(t, {
    runOutcomes: { [REPORTED]: 'passed', [LATEST]: 'crashed' },
    toolOverrides: {
      decideVerdict: () => ({ verdict: 'still_broken', reason: 'x', final: true }),
    },
  });
  await proveIssue(env.input);
  assert.equal(env.printed[1], '1.8.28    passed            TZ Europe/London (offset 0)');
  assert.equal(env.printed[2], '1.11.19   crashed           TZ Europe/London (offset 0)');
});

test('proveIssue: a successful run prints no error line', async (t) => {
  const env = await setup(t);
  await proveIssue(env.input);
  assert.equal(errorLines(env.printed).length, 0);
});
