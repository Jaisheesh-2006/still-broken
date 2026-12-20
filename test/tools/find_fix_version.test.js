import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findFixVersion, PROBE_OUTCOMES } from '../../src/tools/find_fix_version.js';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const NINE = ['1.0.0', '1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6', '1.0.7', '1.0.8'];

function compare(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** A probe whose test fails below `fix` and passes at or above it; records every call. */
function fixedAt(fix, calls = []) {
  const probe = async (version) => {
    calls.push(version);
    return { outcome: compare(version, fix) < 0 ? 'failed_assertion' : 'passed' };
  };
  return { probe, calls };
}

function neverProbe() {
  return async (version) => {
    throw new Error(`probe must not be called (got ${version})`);
  };
}

function assertPlainJson(value) {
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
}

// ---------------------------------------------------------------------------
// PROBE_OUTCOMES
// ---------------------------------------------------------------------------

test('PROBE_OUTCOMES lists the four outcomes and is frozen', () => {
  assert.deepEqual([...PROBE_OUTCOMES], ['passed', 'failed_assertion', 'crashed', 'install_failed']);
  assert.ok(Object.isFrozen(PROBE_OUTCOMES));
});

// ---------------------------------------------------------------------------
// contract examples
// ---------------------------------------------------------------------------

test('example 1: found at 1.8.2 after probing 1.8.1 then 1.8.2', async () => {
  const calls = [];
  const result = await findFixVersion({
    versions: ['1.8.0', '1.8.1', '1.8.2', '1.8.3'],
    reported: '1.8.0',
    latest: '1.8.3',
    probe: async (v) => {
      calls.push(v);
      return { outcome: v === '1.8.1' ? 'failed_assertion' : 'passed' };
    },
  });
  assert.deepEqual(result, {
    outcome: 'found',
    fixVersion: '1.8.2',
    lastBad: '1.8.1',
    firstGood: '1.8.2',
    probes: [
      { version: '1.8.1', outcome: 'failed_assertion', saved: false },
      { version: '1.8.2', outcome: 'passed', saved: false },
    ],
  });
  assert.deepEqual(calls, ['1.8.1', '1.8.2']);
  assertPlainJson(result);
});

test('example 2: no candidates between the endpoints → found at latest, probe never called', async () => {
  const result = await findFixVersion({
    versions: ['1.0.0', '1.0.1'],
    reported: '1.0.0',
    latest: '1.0.1',
    probe: neverProbe(),
  });
  assert.deepEqual(result, { outcome: 'found', fixVersion: '1.0.1', lastBad: '1.0.0', firstGood: '1.0.1', probes: [] });
});

test('no candidates: empty versions list still answers latest without probing', async () => {
  let onProbeCalls = 0;
  const result = await findFixVersion({
    versions: [],
    reported: '2.0.0',
    latest: '2.1.0',
    probe: neverProbe(),
    onProbe: () => { onProbeCalls += 1; },
  });
  assert.deepEqual(result, { outcome: 'found', fixVersion: '2.1.0', lastBad: '2.0.0', firstGood: '2.1.0', probes: [] });
  assert.equal(onProbeCalls, 0);
});

test('example 3: install_failed stops at once with the bracket unchanged', async () => {
  const calls = [];
  const result = await findFixVersion({
    versions: ['1.0.0', '1.0.1', '1.0.2'],
    reported: '1.0.0',
    latest: '1.0.2',
    probe: async (v) => {
      calls.push(v);
      return { outcome: 'install_failed' };
    },
  });
  assert.deepEqual(result, {
    outcome: 'install_failed',
    fixVersion: null,
    lastBad: '1.0.0',
    firstGood: '1.0.2',
    probes: [{ version: '1.0.1', outcome: 'install_failed', saved: false }],
  });
  assert.deepEqual(calls, ['1.0.1']);
});

test('crashed stops at once: no neighbour is tried, the last probe is the one that stopped it', async () => {
  const calls = [];
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe: async (v) => {
      calls.push(v);
      return { outcome: v === '1.0.4' ? 'failed_assertion' : 'crashed' };
    },
  });
  // candidates [1.0.1 … 1.0.7, 1.0.8]: mid index 3 = 1.0.4 (failed), then mid index 5 = 1.0.6 (crashed)
  assert.deepEqual(calls, ['1.0.4', '1.0.6']);
  assert.deepEqual(result, {
    outcome: 'crashed',
    fixVersion: null,
    lastBad: '1.0.4',
    firstGood: '1.0.8',
    probes: [
      { version: '1.0.4', outcome: 'failed_assertion', saved: false },
      { version: '1.0.6', outcome: 'crashed', saved: false },
    ],
  });
});

// ---------------------------------------------------------------------------
// the binary search
// ---------------------------------------------------------------------------

test('binary search picks floor((iBad + iGood) / 2) each time', async () => {
  const { probe, calls } = fixedAt('1.0.6');
  const result = await findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe });
  // (-1,7) → 3 = 1.0.4 fail; (3,7) → 5 = 1.0.6 pass; (3,5) → 4 = 1.0.5 fail; neighbours
  assert.deepEqual(calls, ['1.0.4', '1.0.6', '1.0.5']);
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.6');
  assert.equal(result.lastBad, '1.0.5');
  assert.equal(result.firstGood, '1.0.6');
  assert.deepEqual(result.probes.map((p) => p.version), ['1.0.4', '1.0.6', '1.0.5']);
  assert.ok(result.probes.every((p) => p.saved === false));
});

test('fix at the first candidate: every probe passes and the bracket closes on it', async () => {
  const { probe, calls } = fixedAt('1.0.1');
  const result = await findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe });
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.1');
  assert.equal(result.lastBad, '1.0.0');
  assert.equal(result.firstGood, '1.0.1');
  assert.ok(calls.every((v) => compare(v, '1.0.1') >= 0));
});

test('fix only at latest: every candidate fails and latest is never probed', async () => {
  const { probe, calls } = fixedAt('1.0.8');
  const result = await findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe });
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.8');
  assert.equal(result.lastBad, '1.0.7');
  assert.equal(result.firstGood, '1.0.8');
  assert.ok(!calls.includes('1.0.8'), 'latest is never probed');
  assert.ok(!calls.includes('1.0.0'), 'reported is never probed');
});

test('candidates ignore prereleases, build tags, non-versions, duplicates and versions outside (reported, latest)', async () => {
  const { probe, calls } = fixedAt('1.0.2');
  const result = await findFixVersion({
    versions: ['2.0.0', '1.0.2', '1.0.2', '1.0.1-rc.1', '1.0.2+build.7', 'banana', 42, null, undefined, {}, '0.9.0',
      '1.0.1', '1.0.0', '1.0.3', '1.0.3'],
    reported: '1.0.0',
    latest: '1.0.3',
    probe,
  });
  // candidates [1.0.1, 1.0.2, 1.0.3]: (-1,2) → 0 = 1.0.1 fail; (0,2) → 1 = 1.0.2 pass
  assert.deepEqual(calls, ['1.0.1', '1.0.2']);
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.2');
});

test('versions are sorted numerically, not as strings', async () => {
  const { probe, calls } = fixedAt('1.10.0');
  const result = await findFixVersion({
    versions: ['1.10.0', '1.2.0', '1.9.0', '1.11.0', '1.1.0'],
    reported: '1.1.0',
    latest: '1.11.0',
    probe,
  });
  // candidates [1.2.0, 1.9.0, 1.10.0, 1.11.0]: (-1,3) → 1 = 1.9.0 fail; (1,3) → 2 = 1.10.0 pass
  assert.deepEqual(calls, ['1.9.0', '1.10.0']);
  assert.equal(result.fixVersion, '1.10.0');
  assert.equal(result.lastBad, '1.9.0');
});

test('reported and latest need not be in versions', async () => {
  const { probe, calls } = fixedAt('1.0.2');
  const result = await findFixVersion({ versions: ['1.0.1', '1.0.2'], reported: '1.0.0', latest: '1.0.3', probe });
  assert.deepEqual(calls, ['1.0.1', '1.0.2']);
  assert.deepEqual(result, {
    outcome: 'found',
    fixVersion: '1.0.2',
    lastBad: '1.0.1',
    firstGood: '1.0.2',
    probes: [
      { version: '1.0.1', outcome: 'failed_assertion', saved: false },
      { version: '1.0.2', outcome: 'passed', saved: false },
    ],
  });
});

// ---------------------------------------------------------------------------
// onProbe
// ---------------------------------------------------------------------------

test('onProbe is awaited after every new probe, before the next one', async () => {
  const events = [];
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe: async (v) => {
      events.push(`probe ${v}`);
      return { outcome: compare(v, '1.0.6') < 0 ? 'failed_assertion' : 'passed' };
    },
    onProbe: async (v, outcome) => {
      events.push(`onProbe ${v} ${outcome}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`onProbe done ${v}`);
    },
  });
  assert.equal(result.fixVersion, '1.0.6');
  assert.deepEqual(events, [
    'probe 1.0.4', 'onProbe 1.0.4 failed_assertion', 'onProbe done 1.0.4',
    'probe 1.0.6', 'onProbe 1.0.6 passed', 'onProbe done 1.0.6',
    'probe 1.0.5', 'onProbe 1.0.5 failed_assertion', 'onProbe done 1.0.5',
  ]);
});

test('onProbe is called for a stopping probe too, and a synchronous onProbe is accepted', async () => {
  const seen = [];
  const result = await findFixVersion({
    versions: ['1.0.0', '1.0.1', '1.0.2'],
    reported: '1.0.0',
    latest: '1.0.2',
    probe: async () => ({ outcome: 'crashed' }),
    onProbe: (v, outcome) => { seen.push([v, outcome]); },
  });
  assert.equal(result.outcome, 'crashed');
  assert.deepEqual(seen, [['1.0.1', 'crashed']]);
});

test('an onProbe rejection propagates', async () => {
  const boom = new Error('checkpoint failed');
  await assert.rejects(
    findFixVersion({
      versions: NINE,
      reported: '1.0.0',
      latest: '1.0.8',
      probe: fixedAt('1.0.6').probe,
      onProbe: async () => { throw boom; },
    }),
    (error) => error === boom,
  );
});

test('a probe rejection propagates unchanged', async () => {
  const boom = new Error('npm exploded');
  await assert.rejects(
    findFixVersion({
      versions: NINE,
      reported: '1.0.0',
      latest: '1.0.8',
      probe: async () => { throw boom; },
    }),
    (error) => error === boom,
  );
});

test('probe resolving without a valid outcome is an Error', async () => {
  for (const bad of [undefined, null, {}, { outcome: 'maybe' }, { outcome: 42 }, 'passed']) {
    await assert.rejects(
      findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe: async () => bad }),
      Error,
      `probe resolving to ${JSON.stringify(bad)}`,
    );
  }
});

// ---------------------------------------------------------------------------
// saved probes (checkpoints)
// ---------------------------------------------------------------------------

test('a rerun with saved = all earlier probes returns the same result without calling probe', async () => {
  const first = await findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe: fixedAt('1.0.6').probe });
  const saved = Object.fromEntries(first.probes.map((p) => [p.version, p.outcome]));
  let onProbeCalls = 0;
  const rerun = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe: neverProbe(),
    saved,
    onProbe: () => { onProbeCalls += 1; },
  });
  assert.equal(rerun.outcome, first.outcome);
  assert.equal(rerun.fixVersion, first.fixVersion);
  assert.equal(rerun.lastBad, first.lastBad);
  assert.equal(rerun.firstGood, first.firstGood);
  assert.deepEqual(
    rerun.probes,
    first.probes.map((p) => ({ ...p, saved: true })),
  );
  assert.equal(onProbeCalls, 0, 'onProbe is not called for saved results');
});

test('partially saved: saved versions are answered from saved (saved: true), the rest are probed', async () => {
  const { probe, calls } = fixedAt('1.0.6');
  const onProbeSeen = [];
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe,
    saved: { '1.0.4': 'failed_assertion' },
    onProbe: (v) => { onProbeSeen.push(v); },
  });
  assert.deepEqual(calls, ['1.0.6', '1.0.5']);
  assert.deepEqual(onProbeSeen, ['1.0.6', '1.0.5']);
  assert.deepEqual(result.probes, [
    { version: '1.0.4', outcome: 'failed_assertion', saved: true },
    { version: '1.0.6', outcome: 'passed', saved: false },
    { version: '1.0.5', outcome: 'failed_assertion', saved: false },
  ]);
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.6');
});

test('a saved crashed/install_failed stops a rerun the same way', async () => {
  for (const outcome of ['crashed', 'install_failed']) {
    const result = await findFixVersion({
      versions: ['1.0.0', '1.0.1', '1.0.2'],
      reported: '1.0.0',
      latest: '1.0.2',
      probe: neverProbe(),
      saved: { '1.0.1': outcome },
    });
    assert.deepEqual(result, {
      outcome,
      fixVersion: null,
      lastBad: '1.0.0',
      firstGood: '1.0.2',
      probes: [{ version: '1.0.1', outcome, saved: true }],
    });
  }
});

test('dropping the saved crash from saved retries that version', async () => {
  const calls = [];
  const result = await findFixVersion({
    versions: ['1.0.0', '1.0.1', '1.0.2'],
    reported: '1.0.0',
    latest: '1.0.2',
    probe: async (v) => { calls.push(v); return { outcome: 'passed' }; },
    saved: {},
  });
  assert.deepEqual(calls, ['1.0.1']);
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.1');
});

test('saved is not modified', async () => {
  const saved = Object.freeze({ '1.0.4': 'failed_assertion' });
  const result = await findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe: fixedAt('1.0.6').probe, saved });
  assert.equal(result.fixVersion, '1.0.6');
  assert.deepEqual(saved, { '1.0.4': 'failed_assertion' });

  const unfrozen = { '1.0.4': 'failed_assertion' };
  await findFixVersion({ versions: NINE, reported: '1.0.0', latest: '1.0.8', probe: fixedAt('1.0.6').probe, saved: unfrozen });
  assert.deepEqual(unfrozen, { '1.0.4': 'failed_assertion' });
});

test('saved: null is accepted as no saved results', async () => {
  const { probe, calls } = fixedAt('1.8.2');
  const result = await findFixVersion({
    versions: ['1.8.0', '1.8.1', '1.8.2', '1.8.3'], reported: '1.8.0', latest: '1.8.3', probe, saved: null,
  });
  assert.deepEqual(calls, ['1.8.1', '1.8.2']);
  assert.equal(result.fixVersion, '1.8.2');
});

// ---------------------------------------------------------------------------
// monotonic check
// ---------------------------------------------------------------------------

test('not_monotonic: a saved failure above a saved pass, even though the search found a bracket', async () => {
  const { probe } = fixedAt('1.0.6');
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe,
    saved: { '1.0.2': 'passed', '1.0.5': 'failed_assertion' },
  });
  // search: 1.0.4 (probe, fail), 1.0.6 (probe, pass), 1.0.5 (saved, fail) → bracket (1.0.5, 1.0.6)
  assert.equal(result.outcome, 'not_monotonic');
  assert.equal(result.fixVersion, null);
  assert.equal(result.lastBad, '1.0.5');
  assert.equal(result.firstGood, '1.0.6');
  assert.deepEqual(result.probes, [
    { version: '1.0.4', outcome: 'failed_assertion', saved: false },
    { version: '1.0.6', outcome: 'passed', saved: false },
    { version: '1.0.5', outcome: 'failed_assertion', saved: true },
  ]);
});

test('not_monotonic: saved { [reported]: "passed" } with a failure above it', async () => {
  const result = await findFixVersion({
    versions: ['1.8.0', '1.8.1', '1.8.2', '1.8.3'],
    reported: '1.8.0',
    latest: '1.8.3',
    probe: async (v) => ({ outcome: v === '1.8.1' ? 'failed_assertion' : 'passed' }),
    saved: { '1.8.0': 'passed' },
  });
  assert.equal(result.outcome, 'not_monotonic');
  assert.equal(result.fixVersion, null);
});

test('not_monotonic takes precedence over crashed', async () => {
  const calls = [];
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe: async (v) => { calls.push(v); return { outcome: 'crashed' }; },
    saved: { '1.0.2': 'passed', '1.0.3': 'failed_assertion' },
  });
  assert.deepEqual(calls, ['1.0.4']);
  assert.equal(result.outcome, 'not_monotonic');
  assert.equal(result.fixVersion, null);
  assert.equal(result.lastBad, '1.0.0');
  assert.equal(result.firstGood, '1.0.8');
  assert.deepEqual(result.probes, [{ version: '1.0.4', outcome: 'crashed', saved: false }]);
});

test('not_monotonic takes precedence over a saved install_failed', async () => {
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe: neverProbe(),
    saved: { '1.0.4': 'install_failed', '1.0.1': 'passed', '1.0.7': 'failed_assertion' },
  });
  assert.equal(result.outcome, 'not_monotonic');
  assert.equal(result.fixVersion, null);
});

test('saved results outside [reported, latest] are ignored by the monotonic check', async () => {
  const result = await findFixVersion({
    versions: NINE,
    reported: '1.0.0',
    latest: '1.0.8',
    probe: fixedAt('1.0.6').probe,
    saved: { '0.9.0': 'passed', '2.0.0': 'failed_assertion' },
  });
  assert.equal(result.outcome, 'found');
  assert.equal(result.fixVersion, '1.0.6');
});

// ---------------------------------------------------------------------------
// input validation: TypeError before any probe
// ---------------------------------------------------------------------------

function base(overrides = {}) {
  return { versions: NINE, reported: '1.0.0', latest: '1.0.8', probe: neverProbe(), ...overrides };
}

const BAD_INPUTS = [
  ['versions is not an array (string)', { versions: '1.0.0' }],
  ['versions is not an array (null)', { versions: null }],
  ['versions is not an array (object)', { versions: { 0: '1.0.0' } }],
  ['reported is not x.y.z (1.0)', { reported: '1.0' }],
  ['reported is not x.y.z (v1.0.0)', { reported: 'v1.0.0' }],
  ['reported is not x.y.z (number)', { reported: 1 }],
  ['reported is missing', { reported: undefined }],
  ['latest is not x.y.z (1.0.8.1)', { latest: '1.0.8.1' }],
  ['latest is not x.y.z (null)', { latest: null }],
  ['reported equals latest', { reported: '1.0.8' }],
  ['reported is above latest', { reported: '1.0.9' }],
  ['reported is above latest (numeric order)', { reported: '1.10.0', latest: '1.9.0' }],
  ['probe is not a function', { probe: 'probe' }],
  ['probe is missing', { probe: undefined }],
  ['onProbe is not a function', { onProbe: 'checkpoint' }],
  ['onProbe is an object', { onProbe: {} }],
  ['saved is an array', { saved: [] }],
  ['saved is a string', { saved: 'x' }],
  ['saved is a number', { saved: 5 }],
  ['saved is a Map', { saved: new Map() }],
  ['saved key is not x.y.z', { saved: { '1.0': 'passed' } }],
  ['saved key is a prerelease', { saved: { '1.0.4-beta': 'passed' } }],
  ['saved value is not an outcome', { saved: { '1.0.4': 'ok' } }],
  ['saved value is not a string', { saved: { '1.0.4': true } }],
];

for (const [name, overrides] of BAD_INPUTS) {
  test(`TypeError before any probe when ${name}`, async () => {
    let probed = 0;
    const input = base({ probe: async () => { probed += 1; return { outcome: 'passed' }; }, ...overrides });
    await assert.rejects(findFixVersion(input), TypeError);
    assert.equal(probed, 0);
  });
}

test('TypeError when input is missing entirely', async () => {
  await assert.rejects(findFixVersion(), TypeError);
});
