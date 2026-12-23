// Black-box tests of src/workflow/duplicate_pass.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DUP_STEP_IDS, DUP_WORKFLOW_ID, MAX_DUP_NIGHT_ID, REAL_DUP_TOOLS,
  buildDupWorkflow, createDupDeps, dupClerkStep, dupProveStep, dupScepticStep, runDuplicates,
} from '../../src/workflow/duplicate_pass.js';
import { DUPLICATE_SCHEMA, buildDuplicatePrompt } from '../../src/agents/duplicate.js';
import { NIGHT_LOCK, STATE_DIR } from '../../src/workflow/night.js';
import { takeLock } from '../../src/tools/audit_chain.js';
import { LATEST, NOW, tempRoot } from '../fixtures/workflow/fakes.js';
import {
  EARLIER, KEY, NIGHT, NO, SCEPTIC_COST, SEED_COST, YES, bothFail, dupConfig, dupIssue, ledgerOf, linesOf, logFileOf, makeDupTools, near,
  proofOf, proofPath, recordOf, resultOf, seed, stepOf, verifyPass,
} from '../fixtures/duplicates/fakes.js';

const ROOT = path.resolve('dup-test-root');
const CRASH_CHILD = fileURLToPath(new URL('../fixtures/duplicates/crash_child.js', import.meta.url));
const PAIR = { newer: 1237, older: 596 };
const DAY = 24 * 3600_000;
const BAD_PAIRS = [
  { newer: 596, older: 1237 }, { newer: 596, older: 596 }, { newer: 0, older: -1 }, { newer: '1237', older: 596 }, { newer: 1237 }, { older: 596 },
];

/** A root with #1237 (this night) and #596 (an earlier night), and the step deps over fakes. */
async function setup(t, scenario = {}, { newer = {}, older = {} } = {}) {
  const root = await tempRoot(t, 'still broken dup ');
  await seed(root, 1237, newer);
  await seed(root, 596, { nightId: EARLIER, at: NOW - DAY, ...older });
  const fake = makeDupTools(scenario);
  return { root, fake, deps: createDupDeps({ config: dupConfig(root), tools: fake.tools, now: () => NOW }) };
}

// ---------- constants, createDupDeps, buildDupWorkflow ----------

test('constants', () => {
  assert.equal(DUP_WORKFLOW_ID, 'nightshift-duplicate');
  assert.deepEqual([...DUP_STEP_IDS], ['dup_prove', 'dup_sceptic', 'dup_clerk']);
  assert.equal(MAX_DUP_NIGHT_ID, 50);
  assert.ok(Object.isFrozen(DUP_STEP_IDS) && Object.isFrozen(REAL_DUP_TOOLS));
});

test('createDupDeps: real tools by default, replacements kept, config filled in', () => {
  const runTirion = async () => ({});
  const deps = createDupDeps({ config: dupConfig(ROOT), tools: { runTirion } });
  assert.equal(deps.tools.runTirion, runTirion);
  assert.equal(deps.tools.fetchLinks, REAL_DUP_TOOLS.fetchLinks);
  assert.equal(typeof deps.now, 'function');
  assert.equal(deps.config.ledgerDir, ledgerOf(ROOT));
});

test('createDupDeps and buildDupWorkflow: bad config, tools or now are TypeErrors; 50 characters is the longest night id', () => {
  const config = dupConfig(ROOT);
  for (const build of [createDupDeps, buildDupWorkflow]) {
    assert.throws(() => build({ config: { ...config, nightId: 'n'.repeat(51) } }), { name: 'TypeError', message: /nightId must be at most 50 characters/ });
    for (const bad of [
      { config: undefined }, { config: { ...config, nightId: 'a/b' } }, { config: { ...config, scepticModel: config.reproducerModel } },
      { config, tools: 5 }, { config, tools: { runTirion: 3 } }, { config, now: 7 },
    ]) assert.throws(() => build(bad), TypeError);
  }
  assert.equal(createDupDeps({ config: { ...config, nightId: 'n'.repeat(50) } }).config.nightId.length, 50);
  assert.equal(buildDupWorkflow({ config }).workflow.id, DUP_WORKFLOW_ID);
});

for (const [name, extra, scepticMs] of [
  ['the default Sceptic limit (300 s)', {}, 2 * 300_000 + 60_000],
  ['a Sceptic limit of 30 s', { scepticTimeoutSec: 30 }, 2 * 30_000 + 60_000],
]) {
  test(`buildDupWorkflow: step timeouts and attempts with ${name}`, () => {
    const { workflow } = buildDupWorkflow({ config: dupConfig(ROOT, extra) });
    const steps = workflow.nodes.filter((node) => DUP_STEP_IDS.includes(node.id));
    assert.deepEqual(
      steps.map(({ id, config }) => [id, config.timeout, config.retry?.maxAttempts ?? 1]),
      [['dup_prove', 300_000, 2], ['dup_sceptic', scepticMs, 1], ['dup_clerk', 60_000, 1]],
    );
  });
}

// ---------- dup_prove ----------

test('dupProveStep: both fail today: each proof runs once on the latest version, newer first, in its record\'s zone', async (t) => {
  const h = await setup(t, {}, { newer: { tz: 'Asia/Kolkata' }, older: { tz: null } });
  assert.deepEqual(await dupProveStep(PAIR, h.deps), bothFail(h.root, 1237, 596));
  assert.deepEqual(
    h.fake.calls.runRepro.map((c) => [c.testFile, c.expectedVersion, c.tz]),
    [[proofPath(h.root, 1237), LATEST, 'Asia/Kolkata'], [proofPath(h.root, 596), LATEST, 'UTC']],
  );
});

test('dupProveStep: the older record is its newest still_broken one, whatever a later night says', async (t) => {
  const h = await setup(t);
  await seed(h.root, 596, { nightId: 'night-2026-12-22', at: NOW + DAY, verdict: 'could_not_reproduce', proofFile: null, source: null });
  assert.equal((await dupProveStep(PAIR, h.deps)).outcome, 'both_fail');
});

const UNSAFE = "const fs = require('fs');\nfs.readFileSync('x');\n";
for (const [name, reason, { scenario, ...seeds }, runs] of [
  ['the newer proof passes today', 'passed:1237', { scenario: { outcomes: { 1237: 'passed' } } }, 1],
  ['the newer proof crashes', 'crashed:1237', { scenario: { outcomes: { 1237: 'crashed' } } }, 1],
  ['the older proof passes today', 'passed:596', { scenario: { outcomes: { 596: 'passed' } } }, 2],
  ['the older proof crashes', 'crashed:596', { scenario: { outcomes: { 596: 'crashed' } } }, 2],
  ['both proofs pass: the newer is named', 'passed:1237', { scenario: { outcomes: { 1237: 'passed', 596: 'passed' } } }, 1],
  ['the newer proof is unsafe', 'unsafe_proof:1237', { newer: { source: UNSAFE } }, 0],
  ['the older proof is unsafe', 'unsafe_proof:596', { older: { source: UNSAFE } }, null],
  ['the newer proof file is missing', 'no_proof:1237', { newer: { source: null } }, 0],
  ['the older proof file is missing', 'no_proof:596', { older: { source: null } }, null],
  ['the newer record has no proofFile', 'no_record:1237', { newer: { proofFile: null } }, 0],
  ['the older record has no proofFile', 'no_record:596', { older: { proofFile: null } }, null],
  ['the newer record is not still_broken', 'no_record:1237', { newer: { verdict: 'could_not_reproduce' } }, 0],
  ['the older issue has no still_broken record', 'no_record:596', { older: { verdict: 'already_fixed' } }, null],
  ['this night has no record of the newer issue', 'no_record:1237', { newer: { nightId: EARLIER } }, 0],
]) {
  test(`dupProveStep: ${name} → not_checked ${reason}`, async (t) => {
    const h = await setup(t, scenario, seeds);
    const out = await dupProveStep(PAIR, h.deps);
    assert.equal(out.outcome, 'not_checked');
    assert.equal(out.reason, reason);
    assert.deepEqual(out.proofs, []);
    assert.equal(out.summary, `not_checked ${reason}`);
    if (runs !== null) assert.equal(h.fake.count('runRepro'), runs);
    else assert.ok(!(h.fake.calls.runRepro ?? []).some((c) => c.testFile === proofPath(h.root, 596)), 'the older proof never ran');
  });
}

/** #596 marked a duplicate, with a proof file of its own so a test can tell which record was used. */
async function seedOlderDuplicate(root, seeds = {}) {
  writeFileSync(path.join(root, 'proofs', '5960.test.cjs'), proofOf());
  await seed(root, 596, { verdict: 'duplicate', duplicateOf: 300, proofFile: 'proofs/5960.test.cjs', tz: 'Asia/Tokyo', ...seeds });
}

test('dupProveStep: an older issue whose only record is a duplicate one still counts', async (t) => {
  const h = await setup(t, {}, { older: { verdict: 'duplicate', duplicateOf: 300, tz: 'Asia/Tokyo' } });
  assert.deepEqual(await dupProveStep(PAIR, h.deps), bothFail(h.root, 1237, 596));
  assert.deepEqual(h.fake.calls.runRepro.map((c) => [c.testFile, c.tz]), [[proofPath(h.root, 1237), 'UTC'], [proofPath(h.root, 596), 'Asia/Tokyo']]);
});

for (const [when, seeds] of [
  ['newer', {}],
  ['older', { nightId: 'night-2026-12-18', at: NOW - 2 * DAY }],
]) {
  test(`dupProveStep: the older issue's still_broken record is used, not its ${when} duplicate one`, async (t) => {
    const h = await setup(t);
    await seedOlderDuplicate(h.root, seeds);
    assert.deepEqual(await dupProveStep(PAIR, h.deps), bothFail(h.root, 1237, 596));
    assert.deepEqual(h.fake.calls.runRepro.map((c) => [c.testFile, c.tz]), [[proofPath(h.root, 1237), 'UTC'], [proofPath(h.root, 596), 'UTC']]);
  });
}

for (const verdict of ['already_fixed', 'could_not_reproduce']) {
  test(`dupProveStep: an older issue with only an ${verdict} record does not count`, async (t) => {
    const h = await setup(t, {}, { older: { verdict } });
    const out = await dupProveStep(PAIR, h.deps);
    assert.deepEqual([out.outcome, out.reason, out.proofs], ['not_checked', 'no_record:596', []]);
  });
}

test('dupProveStep: a newer issue that is already a duplicate is not compared again', async (t) => {
  const h = await setup(t, {}, { newer: { verdict: 'duplicate', duplicateOf: 300 } });
  const out = await dupProveStep(PAIR, h.deps);
  assert.deepEqual([out.outcome, out.reason, out.proofs], ['not_checked', 'no_record:1237', []]);
  assert.equal(h.fake.count('runRepro'), 0);
});

test('dupProveStep: a failed install throws install_failed:<version>; npm errors pass through', async (t) => {
  const h = await setup(t, { installs: ['install_failed'] });
  await assert.rejects(dupProveStep(PAIR, h.deps), new RegExp(`install_failed:${LATEST.replaceAll('.', String.raw`\.`)}`));
  h.deps.tools.npmVersions = async () => { throw new Error('npm down'); };
  await assert.rejects(dupProveStep(PAIR, { ...h.deps }), /npm down/);
});

// ---------- dup_sceptic ----------

const askSceptic = (h) => dupScepticStep({ ...PAIR, prove: bothFail(h.root, 1237, 596) }, h.deps);

test('dupScepticStep: a yes; Tirion gets its own session, an empty folder, the prompt, the schema and the Sceptic\'s limits', async (t) => {
  const h = await setup(t);
  const out = await askSceptic(h);
  assert.deepEqual(out, {
    outcome: 'ok', same: true, reason: YES.reason, costUsd: SCEPTIC_COST, modelRequests: 1, summary: `same bug: ${YES.reason} [requests 1]`,
  });
  const [call, ...more] = h.fake.calls.runTirion;
  assert.equal(more.length, 0);
  const cwd = path.join(h.deps.config.workRoot, 'issue-1237-duplicate');
  const expected = {
    role: 'sceptic', issue: 1237, nightId: `${NIGHT}-dup-596`, cwd, model: 'claude-sonnet-5-5', timeoutSec: 300, maxRequests: 8, costCapUsd: 1,
    tirionExe: h.deps.config.tirionExe,
  };
  for (const [key, value] of Object.entries(expected)) assert.equal(call[key], value, key);
  assert.deepEqual(call.schema, DUPLICATE_SCHEMA);
  assert.deepEqual(readdirSync(cwd), []);
  const side = (number) => ({ issue: dupIssue(number), testSource: proofOf() });
  assert.equal(call.prompt, buildDuplicatePrompt({ older: side(596), newer: side(1237) }));
});

test('dupScepticStep: a no', async (t) => {
  const h = await setup(t, { sceptic: { '1237-596': [NO] } });
  const out = await askSceptic(h);
  assert.deepEqual([out.outcome, out.same, out.summary], ['ok', false, 'different: Two causes. [requests 1]']);
});

test('dupScepticStep: no valid answer is asked once more; both calls are counted', async (t) => {
  const h = await setup(t, { sceptic: { '1237-596': [{ outcome: 'timeout', reason: 'exit_143', modelRequests: null }, YES] } });
  const out = await askSceptic(h);
  assert.deepEqual([out.outcome, out.same, out.modelRequests], ['ok', true, 1]);
  assert.ok(near(out.costUsd, 2 * SCEPTIC_COST));
  const [a, b] = h.fake.calls.runTirion;
  assert.equal(a.nightId, b.nightId);
});

for (const [name, answer, reason] of [
  ['timeouts', { outcome: 'timeout', reason: 'exit_143' }, 'exit_143'],
  ['failed runs holding a yes', { outcome: 'failed', output: YES, reason: 'boom' }, 'boom'],
  ['answers of another shape', { same_bug: true }, 'bad_shape'],
]) {
  test(`dupScepticStep: two ${name} are no answer, never a yes, and there is no third call`, async (t) => {
    const h = await setup(t, { sceptic: { '1237-596': [answer, answer, YES] } });
    const out = await askSceptic(h);
    assert.deepEqual(out, {
      outcome: 'no_answer', same: false, reason, costUsd: out.costUsd, modelRequests: 2, summary: `no answer: ${reason} [requests 2]`,
    });
    assert.ok(near(out.costUsd, 2 * SCEPTIC_COST));
    assert.equal(h.fake.count('runTirion'), 2);
  });
}

test('dupScepticStep: a long reason is clipped in the summary', async (t) => {
  const h = await setup(t, { sceptic: { '1237-596': [{ reason: 'r'.repeat(900), same_bug: true }] } });
  const { summary } = await askSceptic(h);
  assert.ok(summary.endsWith(' [requests 1]'));
  // Ambiguity (reported), as in steps.test.js: the code keeps 300 characters and adds '…'; accept an optional marker.
  const clipped = summary.slice('same bug: '.length, -' [requests 1]'.length).replace(/…$/, '');
  assert.ok(clipped.length <= 300 && /^r+$/.test(clipped), String(summary.length));
});

for (const issue of [596, 1237]) {
  test(`dupScepticStep: GitHub cannot give #${issue} → no answer, Tirion not called`, async (t) => {
    const h = await setup(t, { issues: { [issue]: null } });
    const out = await askSceptic(h);
    assert.deepEqual([out.outcome, out.same, out.reason, out.costUsd], ['no_answer', false, `issue_unavailable:${issue}`, 0]);
    assert.equal(h.fake.count('runTirion'), 0);
  });
}

test('dupScepticStep: a bad pair, or prove not both_fail, is a TypeError', async (t) => {
  const h = await setup(t);
  const prove = bothFail(h.root, 1237, 596);
  for (const pair of BAD_PAIRS) await assert.rejects(async () => dupScepticStep({ ...pair, prove }, h.deps), TypeError, JSON.stringify(pair));
  for (const bad of [undefined, null, { ...prove, outcome: 'not_checked' }]) {
    await assert.rejects(async () => dupScepticStep({ ...PAIR, prove: bad }, h.deps), TypeError);
  }
  assert.equal(h.fake.count('runTirion'), 0);
});

// ---------- dup_clerk ----------

const answered = (same, extra = {}) => ({
  outcome: 'ok', same, reason: same ? YES.reason : NO.reason, costUsd: SCEPTIC_COST, modelRequests: 1, summary: 's', ...extra,
});
const clerk = (h, sceptic = answered(true), over = {}) => dupClerkStep({ ...PAIR, prove: bothFail(h.root, 1237, 596), sceptic, ...over }, h.deps);

test('dupClerkStep: same bug → verdict duplicate of the older issue, the check and its cost recorded, the rest kept', async (t) => {
  const h = await setup(t, {}, { newer: { runs: [{ kind: 'repro' }], gate: { mode: 'sonar' } } });
  const before = await recordOf(h.root, 1237);
  assert.deepEqual(await clerk(h), { outcome: 'duplicate', duplicateOf: 596, summary: 'duplicate of #596' });
  const after = await recordOf(h.root, 1237);
  assert.ok(near(after.costUsd, SEED_COST + SCEPTIC_COST));
  assert.deepEqual(after, {
    ...before, verdict: 'duplicate', reason: 'same_bug', duplicateOf: 596, costUsd: after.costUsd, updatedAt: after.updatedAt,
    runs: [{ kind: 'repro' }, { kind: 'duplicate_check', with: 596, same: true, reason: YES.reason, latest: LATEST }],
  });
});

for (const [name, sceptic, proveOver, outcome, same, reason] of [
  ['a no', answered(false), {}, 'different', false, NO.reason],
  ['no answer', answered(false, { outcome: 'no_answer', reason: 'exit_143' }), {}, 'not_checked', null, 'exit_143'],
  ['a yes on a run that gave no valid answer', answered(true, { outcome: 'no_answer', reason: 'boom' }), {}, 'not_checked', null, 'boom'],
  ['proofs that do not both fail', null, { outcome: 'not_checked', reason: 'passed:596', proofs: [] }, 'not_checked', null, 'passed:596'],
  ['a yes although the proofs do not both fail', answered(true), { outcome: 'not_checked', reason: 'passed:596', proofs: [] }, 'not_checked', null, 'passed:596'],
]) {
  test(`dupClerkStep: ${name} never sets duplicate; the check is recorded`, async (t) => {
    const h = await setup(t);
    const out = await clerk(h, sceptic, { prove: { ...bothFail(h.root, 1237, 596), ...proveOver } });
    assert.deepEqual(out, { outcome, duplicateOf: null, summary: outcome === 'different' ? 'different from #596' : `not_checked ${reason}` });
    const record = await recordOf(h.root, 1237);
    assert.deepEqual([record.verdict, record.reason, record.duplicateOf], ['still_broken', 'fails_today', null]);
    assert.deepEqual(record.runs, [{ kind: 'duplicate_check', with: 596, same, reason, latest: LATEST }]);
  });
}

test('dupClerkStep: a rerun replaces the pair\'s entry and adds no cost again; another pair adds its own', async (t) => {
  const h = await setup(t);
  await clerk(h, answered(false));
  await clerk(h, answered(false, { reason: 'Reworded.' }));
  let record = await recordOf(h.root, 1237);
  assert.deepEqual(record.runs.map((r) => [r.with, r.reason]), [[596, 'Reworded.']]);
  assert.ok(near(record.costUsd, SEED_COST + SCEPTIC_COST), String(record.costUsd));

  await clerk(h, answered(true), { older: 700 });
  const out = await clerk(h, answered(true), { older: 700 });
  assert.equal(out.outcome, 'duplicate');
  record = await recordOf(h.root, 1237);
  assert.deepEqual(record.runs.map((r) => [r.with, r.same]), [[596, false], [700, true]]);
  assert.equal(record.duplicateOf, 700);
  assert.ok(near(record.costUsd, SEED_COST + 2 * SCEPTIC_COST), String(record.costUsd));
});

test('dupClerkStep: a duplicate points to the first original through a chain, from any night', async (t) => {
  const h = await setup(t);
  await seed(h.root, 596, { verdict: 'duplicate', duplicateOf: 300 });
  await seed(h.root, 300, { nightId: EARLIER, verdict: 'duplicate', duplicateOf: 100 });
  assert.deepEqual(await clerk(h), { outcome: 'duplicate', duplicateOf: 100, summary: 'duplicate of #100' });
  assert.equal((await recordOf(h.root, 1237)).duplicateOf, 100);
});

test('dupClerkStep: this night\'s duplicates of the newer issue are pointed to the original too, others stay', async (t) => {
  const h = await setup(t);
  await seed(h.root, 2000, { verdict: 'duplicate', duplicateOf: 1237 });
  await seed(h.root, 2001, { verdict: 'duplicate', duplicateOf: 700 });
  await seed(h.root, 2002, { nightId: EARLIER, verdict: 'duplicate', duplicateOf: 1237 });
  await clerk(h);
  await clerk(h);
  assert.equal((await recordOf(h.root, 2000)).duplicateOf, 596);
  assert.equal((await recordOf(h.root, 2001)).duplicateOf, 700);
  assert.equal((await recordOf(h.root, 2002, EARLIER)).duplicateOf, 1237, 'another night\'s record is not rewritten');
});

test('dupClerkStep: no record of this night → no_record, nothing written', async (t) => {
  const h = await setup(t, {}, { newer: { nightId: EARLIER } });
  assert.deepEqual(await clerk(h), { outcome: 'no_record', duplicateOf: null, summary: 'no_record' });
  assert.equal(await recordOf(h.root, 1237), null);
});

test('dupProveStep and dupClerkStep: a bad pair, or a missing prove, is a TypeError', async (t) => {
  const h = await setup(t);
  for (const pair of BAD_PAIRS) {
    await assert.rejects(async () => dupProveStep(pair, h.deps), TypeError, JSON.stringify(pair));
    await assert.rejects(async () => dupClerkStep({ prove: bothFail(h.root, 1237, 596), sceptic: answered(true), ...pair }, h.deps), TypeError, JSON.stringify(pair));
  }
  for (const prove of [undefined, null]) await assert.rejects(async () => clerk(h, answered(true), { prove }), TypeError);
  assert.equal((await recordOf(h.root, 1237)).verdict, 'still_broken');
});

// ---------- runDuplicates (the real engine, store, chain and lock) ----------

async function dupPass(root, scenario = {}, input = {}) {
  const fake = makeDupTools(scenario);
  const prints = [];
  const result = await runDuplicates({
    nightId: NIGHT, config: dupConfig(root), budgetUsd: 5, auditKey: KEY, now: () => NOW, print: (l) => prints.push(l), deps: { tools: fake.tools }, ...input,
  });
  return { result, fake, prints };
}

const pairNames = (result) => result.pairs.map((p) => `${p.newer}-${p.older}`);
const startOf = (root) => resultOf(linesOf(root).find((l) => stepOf(l) === 'dup_start'));

/** GitHub's replies for the real fetchIssue and fetchLinks: #596 has a comment naming #1237. */
async function githubFetch(url) {
  const [, number, timeline] = /\/repos\/iamkun\/dayjs\/issues\/(\d+)(\/timeline)?/.exec(String(url));
  const issue = dupIssue(Number(number));
  const body = timeline
    ? (number === '596' ? [{ event: 'commented', body: 'Same as issue #1237' }] : [])
    : { number: issue.number, title: issue.title, body: issue.body, created_at: issue.createdAt, labels: [], state: 'open', html_url: issue.url };
  return { ok: true, status: 200, headers: new Headers(), json: async () => body };
}

test('runDuplicates: #1237 is a duplicate of #596, end to end with the real GitHub readers', async (t) => {
  const root = await tempRoot(t, 'still broken dup ');
  await seed(root, 596);
  await seed(root, 1237, { source: proofOf({ plugins: ['customParseFormat'] }) });
  const { result, fake, prints } = await dupPass(root, { keepReal: ['fetchIssue', 'fetchLinks'] }, { config: dupConfig(root, { fetch: githubFetch }) });
  assert.deepEqual(result, {
    exitCode: 0, reason: 'done', pairs: [{ newer: 1237, older: 596, linked: true, shared: ['0001-01-01'] }], duplicates: { 1237: 596 }, costUsd: result.costUsd,
  });
  assert.ok(near(result.costUsd, SCEPTIC_COST));
  assert.equal(fake.count('runTirion'), 1);
  const record = await recordOf(root, 1237);
  assert.deepEqual([record.verdict, record.reason, record.duplicateOf], ['duplicate', 'same_bug', 596]);
  assert.equal((await recordOf(root, 596)).verdict, 'still_broken');
  assert.equal(startOf(root), 'pairs 1237-596 (1 linked); 0 issues without readable links; budget $5.0000');
  assert.equal(prints.at(-1), `duplicates ${NIGHT} stopped (done): 1 pairs, 1 duplicates`);
  assert.equal((await verifyPass(root)).exitCode, 0);
});

test('runDuplicates: the original may come from any night; only this night\'s issues are checked', async (t) => {
  const root = await tempRoot(t);
  await seed(root, 596, { nightId: EARLIER, at: NOW - DAY });
  await seed(root, 700, { nightId: EARLIER, at: NOW - DAY, source: proofOf({ input: '0001-01-01' }) });
  await seed(root, 1237);
  const { result } = await dupPass(root, { sceptic: { '1237-596': [NO], '1237-700': [NO] } });
  assert.deepEqual(pairNames(result), ['1237-596', '1237-700']);
  assert.deepEqual(result.duplicates, {});
});

test('runDuplicates: an issue whose own text names the other is linked to it', async (t) => {
  const root = await tempRoot(t);
  await seed(root, 596, { source: proofOf({ input: '1999-01-01' }) });
  await seed(root, 1237);
  const { result } = await dupPass(root, { issues: { 1237: { ...dupIssue(1237), body: 'like #596' } } });
  assert.deepEqual(result.pairs, [{ newer: 1237, older: 596, linked: true, shared: [] }]);
});

test('runDuplicates: no pairs is a clean pass; other verdicts and missing proofs are left out', async (t) => {
  const root = await tempRoot(t);
  await seed(root, 100, { verdict: 'already_fixed' });
  await seed(root, 200, { source: null });
  await seed(root, 300, { proofFile: null });
  await seed(root, 1237);
  const { result, fake, prints } = await dupPass(root);
  assert.deepEqual(result, { exitCode: 0, reason: 'done', pairs: [], duplicates: {}, costUsd: 0 });
  assert.equal(fake.count('runTirion'), 0);
  assert.ok(startOf(root).startsWith('pairs none'), startOf(root));
  assert.equal(prints.at(-1), `duplicates ${NIGHT} stopped (done): 0 pairs, 0 duplicates`);
});

test('runDuplicates: when GitHub cannot be read an issue has no links, and the start line counts it', async (t) => {
  const root = await tempRoot(t);
  for (const issue of [500, 596, 1237]) await seed(root, issue, { source: proofOf({ input: `000${issue % 10}-01-01` }) });
  await seed(root, 1237, { source: proofOf({ input: '0006-01-01' }) });
  const { result } = await dupPass(root, { links: { 500: 'rate_limited', 596: 'throw' } });
  assert.deepEqual(result.pairs, [{ newer: 1237, older: 596, linked: false, shared: ['0006-01-01'] }]);
  assert.equal(startOf(root), 'pairs 1237-596 (0 linked); 2 issues without readable links; budget $5.0000');
});

test('runDuplicates: once an issue is a duplicate its other pairs are skipped', async (t) => {
  const root = await tempRoot(t);
  for (const issue of [500, 596]) await seed(root, issue, { nightId: EARLIER });
  await seed(root, 1237);
  const { result, fake } = await dupPass(root);
  assert.deepEqual(pairNames(result), ['1237-500', '1237-596']);
  assert.deepEqual(result.duplicates, { 1237: 500 });
  assert.equal(result.exitCode, 0);
  assert.equal(fake.count('runTirion'), 1);
  assert.deepEqual(linesOf(root).filter((l) => stepOf(l) === 'dup_skip').map(resultOf), ['already a duplicate of #500']);
});

test('runDuplicates: a duplicate of a duplicate points to the first original', async (t) => {
  const root = await tempRoot(t);
  await seed(root, 596);
  await seed(root, 700, { nightId: EARLIER, at: NOW - DAY });
  await seed(root, 700);
  await seed(root, 900);
  const { result } = await dupPass(root, { sceptic: { '900-596': [NO] } });
  assert.deepEqual(pairNames(result), ['700-596', '900-596', '900-700']);
  assert.deepEqual(result.duplicates, { 700: 596, 900: 596 });
});

/** #596, #700 and #900, seen this night only. */
async function chainRoot(t) {
  const root = await tempRoot(t);
  for (const issue of [596, 700, 900]) await seed(root, issue);
  return root;
}
const checksOf = async (root, issue) => (await recordOf(root, issue)).runs.map((r) => [r.with, r.same]);

test('runDuplicates: #700 becomes a duplicate during the pass, and #900 still reaches the first original through it', async (t) => {
  const root = await chainRoot(t);
  const { result, fake } = await dupPass(root, { sceptic: { '700-596': [YES], '900-596': [NO], '900-700': [YES] } });
  assert.deepEqual([result.exitCode, result.reason], [0, 'done']);
  assert.deepEqual(pairNames(result), ['700-596', '900-596', '900-700']);
  assert.deepEqual(result.duplicates, { 700: 596, 900: 596 });
  assert.equal(fake.count('runTirion'), 3);
  assert.deepEqual(await checksOf(root, 900), [[596, false], [700, true]]);
  assert.equal((await recordOf(root, 900)).duplicateOf, 596);
  assert.equal((await verifyPass(root)).exitCode, 0);
});

test('runDuplicates: restarted after #700 was marked, the pair 900-700 is still proposed and finished', async (t) => {
  const root = await chainRoot(t);
  const first = await dupPass(root, { sceptic: { '700-596': [YES] } }, { budgetUsd: SCEPTIC_COST });
  assert.deepEqual([first.result.reason, first.result.duplicates], ['budget', { 700: 596 }]);
  const { result, fake } = await dupPass(root, { sceptic: { '900-596': [NO], '900-700': [YES] } });
  assert.deepEqual([result.exitCode, result.reason], [0, 'done']);
  assert.ok(pairNames(result).includes('900-700'), String(pairNames(result)));
  assert.deepEqual(result.duplicates, { 700: 596, 900: 596 });
  assert.equal(fake.count('runTirion'), 2, 'the pair 700-596 is not asked again');
  assert.deepEqual(await checksOf(root, 900), [[596, false], [700, true]]);
  assert.ok(near(result.costUsd, 3 * SCEPTIC_COST), String(result.costUsd));
});

test('runDuplicates: an issue that is already a duplicate is never the newer one of a pair', async (t) => {
  const root = await tempRoot(t);
  await seed(root, 596);
  await seed(root, 1237, { verdict: 'duplicate', duplicateOf: 596 });
  const before = await recordOf(root, 1237);
  const { result, fake } = await dupPass(root);
  assert.deepEqual([result.pairs, result.duplicates], [[], { 1237: 596 }]);
  assert.equal(fake.count('runTirion') + fake.count('runRepro'), 0);
  assert.deepEqual(await recordOf(root, 1237), before);
});

test('runDuplicates: proofs that do not both fail today never reach the Sceptic, and nothing is a duplicate', async (t) => {
  const { root } = await setup(t);
  const { result, fake } = await dupPass(root, { outcomes: { 596: 'passed' } });
  assert.equal(result.exitCode, 0);
  assert.equal(fake.count('runTirion'), 0);
  assert.deepEqual(result.duplicates, {});
  assert.deepEqual((await recordOf(root, 1237)).runs.map((r) => [r.same, r.reason]), [[null, 'passed:596']]);
});

test('runDuplicates: dup_prove gets two attempts; the Sceptic step one', async (t) => {
  const once = await setup(t);
  assert.deepEqual((await dupPass(once.root, { installs: ['install_failed'] })).result.duplicates, { 1237: 596 });
  const twice = await setup(t);
  const failed = await dupPass(twice.root, { installs: ['install_failed', 'install_failed'] });
  assert.equal(failed.result.exitCode, 1);
  assert.equal(failed.fake.count('installVersion'), 2);
  const thrown = await setup(t);
  const sceptic = await dupPass(thrown.root, { sceptic: { '1237-596': [new Error('tirion exploded')] } });
  assert.equal(sceptic.result.exitCode, 1);
  assert.equal(sceptic.fake.count('runTirion'), 1);
  assert.deepEqual(sceptic.result.duplicates, {});
});

test('runDuplicates: a second pass calls no Tirion and counts no cost twice', async (t) => {
  for (const [answer, duplicates] of [[NO, {}], [YES, { 1237: 596 }]]) {
    const { root } = await setup(t);
    await dupPass(root, { sceptic: { '1237-596': [answer] } });
    const { runs, costUsd } = await recordOf(root, 1237);
    const { result, fake } = await dupPass(root);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.duplicates, duplicates);
    assert.ok(near(result.costUsd, SCEPTIC_COST), String(result.costUsd));
    assert.equal(fake.count('runTirion'), 0);
    const after = await recordOf(root, 1237);
    assert.deepEqual([after.runs, after.costUsd], [runs, costUsd]);
    assert.equal((await verifyPass(root)).exitCode, 0);
  }
});

for (const when of ['before', 'after']) {
  test(`runDuplicates: killed just ${when} dup_clerk writes, a restart finishes without asking or paying again`, async (t) => {
    const { root } = await setup(t);
    const code = await new Promise((resolve) => {
      execFile(process.execPath, [CRASH_CHILD, root, when], { timeout: 60_000 }, (error) => resolve(error?.code ?? 0));
    });
    assert.equal(code, 7, 'the child died inside dup_clerk');
    const { result, fake } = await dupPass(root);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.duplicates, { 1237: 596 });
    assert.equal(fake.count('runTirion'), 0);
    assert.ok(near(result.costUsd, SCEPTIC_COST), String(result.costUsd));
    const record = await recordOf(root, 1237);
    assert.ok(near(record.costUsd, SEED_COST + SCEPTIC_COST), String(record.costUsd));
    assert.equal(record.runs.length, 1);
    assert.equal((await verifyPass(root)).exitCode, 0);
  });
}

test('runDuplicates: stops at the budget before the next pair', async (t) => {
  const { root } = await setup(t);
  await seed(root, 1300);
  const { result, prints } = await dupPass(root, { sceptic: { '1237-596': [NO] } }, { budgetUsd: 0.05 });
  assert.deepEqual([result.exitCode, result.reason], [0, 'budget']);
  assert.ok(linesOf(root).some((l) => stepOf(l) === 'budget_stop'));
  assert.equal((await recordOf(root, 1300)).verdict, 'still_broken');
  assert.ok(prints.at(-1).startsWith(`duplicates ${NIGHT} stopped (budget): `), prints.at(-1));
});

test('runDuplicates: the night lock held → exit 2, no duplicates, nothing run', async (t) => {
  const { root } = await setup(t);
  await seed(root, 2000, { verdict: 'duplicate', duplicateOf: 596 });
  await mkdir(path.join(root, STATE_DIR), { recursive: true });
  const held = await takeLock({ lock: path.join(root, NIGHT_LOCK) });
  try {
    const { result, fake } = await dupPass(root);
    assert.deepEqual([result.exitCode, result.reason, result.duplicates], [2, 'night_already_running', {}]);
    assert.equal(fake.count('runTirion') + fake.count('runRepro'), 0);
    assert.equal(existsSync(logFileOf(root)), false);
  } finally {
    await held.release();
  }
});

test('runDuplicates: bad input is a TypeError and writes nothing', async (t) => {
  const root = await tempRoot(t);
  rmSync(path.join(root, 'runs'), { recursive: true, force: true });
  for (const patch of [
    { nightId: 'n'.repeat(51) }, { nightId: '' }, { nightId: undefined }, { config: undefined }, { config: dupConfig(root, { scepticModel: '' }) },
    { budgetUsd: 0 }, { budgetUsd: -1 }, { budgetUsd: '5' }, { budgetUsd: undefined }, { budgetUsd: null }, { deps: { tools: { runTirion: 3 } } },
  ]) await assert.rejects(dupPass(root, {}, patch), TypeError, JSON.stringify(patch));
  assert.equal(existsSync(path.join(root, 'runs')), false);
});
