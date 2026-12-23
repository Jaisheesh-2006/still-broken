// Black-box tests of src/workflow/fix_workflow.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { FileOmegaAuditLogStore } from '@future-agi/omega-core';
import {
  FIX_STEP_IDS, FIX_WORKFLOW_ID, MAX_FIX_ATTEMPTS, REAL_FIX_TOOLS,
  buildFixWorkflow, createFixDeps, fixCandidates, fixClerkStep, fixGateStep, fixJudgeStep, fixPrStep, fixWorkflowCeiling,
  fixerStep, runFixes,
} from '../../src/workflow/fix_workflow.js';
import { buildFixerPrompt } from '../../src/agents/fixer.js';
import { toForkTest } from '../../src/tools/fork_test.js';
import { readRecord, listRecords, writeRecord } from '../../src/tools/ledger.js';
import { appendLog } from '../../src/tools/log.js';
import { auditDir as auditDirOf, verifyLog } from '../../src/cli/verify_log.js';
import { takeLock, AUDIT_FILE } from '../../src/tools/audit_chain.js';
import { NIGHT_LOCK, STATE_DIR, costFromLog, stateFileFor } from '../../src/workflow/night.js';
import {
  HEAD_SHA, KEY, MARKER, NIGHT, NOW, PR_URL, SONAR_TOKEN, GITHUB_TOKEN, SRC_DIFF,
  bigDiff, changedFix, diffOf, fixConfig, fsProof, goodProof, ledgerDirOf, makeClock, makeFixDeps, makeFixTools, makeRun,
  okRepo, passedCi, passedGate, readyPr, seedIssue, tempRoot, workDirOf,
} from '../fixtures/fix/fakes.js';

const ROOT = path.resolve('fix-test-root');
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---------------------------------------------------------------------------
// constants
// ---------------------------------------------------------------------------

test('constants', () => {
  assert.equal(MAX_FIX_ATTEMPTS, 3);
  assert.equal(FIX_WORKFLOW_ID, 'nightshift-fix');
  assert.deepEqual([...FIX_STEP_IDS], ['fixer', 'fix_pr', 'fix_gate', 'fix_judge', 'fix_clerk']);
  assert.ok(Object.isFrozen(FIX_STEP_IDS));
});

test('REAL_FIX_TOOLS is frozen and holds every tool the fix steps call', () => {
  assert.ok(Object.isFrozen(REAL_FIX_TOOLS));
  for (const name of ['fetchIssue', 'prepareWorktree', 'resetWorktree', 'runTirion', 'openPr', 'sonarGate', 'ciState']) {
    assert.equal(typeof REAL_FIX_TOOLS[name], 'function', name);
  }
});

// ---------------------------------------------------------------------------
// createFixDeps
// ---------------------------------------------------------------------------

test('createFixDeps: fixer defaults come from the reproducer model, 900 s and 40 requests', () => {
  const deps = createFixDeps({ config: fixConfig(ROOT) });
  assert.equal(deps.config.fixerModel, 'claude-opus-5-5');
  assert.equal(deps.config.fixerTimeoutSec, 900);
  assert.equal(deps.config.fixerMaxRequests, 40);
  assert.equal(deps.config.fixIssueCapUsd, null, 'no cap by default');
  assert.equal(deps.config.gate, true);
  assert.equal(deps.config.root, ROOT);
  assert.equal(typeof deps.now, 'function');
  assert.equal(typeof deps.sleep, 'function');
  assert.equal(typeof deps.chainHead, 'function');
  assert.equal(deps.chainHead(), null, 'no chain head by default');
  assert.equal(deps.tools.runTirion, REAL_FIX_TOOLS.runTirion, 'real tools by default');
});

test('createFixDeps: fixer fields can be overridden', () => {
  const deps = createFixDeps({ config: fixConfig(ROOT, { fixerModel: 'claude-sonnet-5-5', fixerTimeoutSec: 120, fixerMaxRequests: 7, fixIssueCapUsd: 1.5 }) });
  assert.equal(deps.config.fixIssueCapUsd, 1.5);
  assert.equal(deps.config.fixerModel, 'claude-sonnet-5-5');
  assert.equal(deps.config.fixerTimeoutSec, 120);
  assert.equal(deps.config.fixerMaxRequests, 7);
});

test('createFixDeps: checkStepConfig defaults and derived folders are filled in', () => {
  const deps = createFixDeps({ config: fixConfig(ROOT) });
  assert.equal(deps.config.providerProfile, 'claude-plan');
  assert.equal(deps.config.ledgerRoot, path.join(ROOT, 'runs', 'ledger'));
  assert.equal(deps.config.ledgerDir, path.join(ROOT, 'runs', 'ledger', NIGHT));
  assert.equal(deps.config.proofsDir, path.join(ROOT, 'proofs'));
});

test('createFixDeps: replacements and injected functions are kept, other tools stay real', () => {
  const runTirion = async () => ({});
  const now = () => 7;
  const sleep = async () => {};
  const chainHead = () => ({ index: 3, hash: 'ab' });
  const run = async () => ({ code: 0, stdout: '', stderr: '' });
  const deps = createFixDeps({ config: fixConfig(ROOT), tools: { runTirion }, now, run, sleep, chainHead });
  assert.equal(deps.tools.runTirion, runTirion);
  assert.equal(deps.tools.openPr, REAL_FIX_TOOLS.openPr);
  assert.equal(deps.now, now);
  assert.equal(deps.run, run);
  assert.equal(deps.sleep, sleep);
  assert.equal(deps.chainHead, chainHead);
  assert.deepEqual(deps.chainHead(), { index: 3, hash: 'ab' });
});

test('createFixDeps: the Fixer needs the gate', () => {
  for (const gate of [false, undefined]) {
    const config = fixConfig(ROOT);
    if (gate === undefined) delete config.gate; else config.gate = gate;
    assert.throws(() => createFixDeps({ config }), { name: 'TypeError', message: /the Fixer needs the gate/ }, String(gate));
  }
});

test('createFixDeps: the gate needs both tokens (as checkStepConfig)', () => {
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT, { sonarToken: '' }) }), TypeError);
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT, { token: undefined }) }), TypeError);
});

for (const [name, patch] of [
  ['fixerModel empty', { fixerModel: '' }],
  ['fixerModel not a string', { fixerModel: 5 }],
  ['fixerTimeoutSec 0', { fixerTimeoutSec: 0 }],
  ['fixerTimeoutSec fractional', { fixerTimeoutSec: 1.5 }],
  ['fixerTimeoutSec a string', { fixerTimeoutSec: '900' }],
  ['fixerMaxRequests negative', { fixerMaxRequests: -1 }],
  ['fixerMaxRequests NaN', { fixerMaxRequests: Number.NaN }],
  ['fixIssueCapUsd 0', { fixIssueCapUsd: 0 }],
  ['fixIssueCapUsd negative', { fixIssueCapUsd: -1 }],
  ['fixIssueCapUsd NaN', { fixIssueCapUsd: Number.NaN }],
  ['fixIssueCapUsd infinite', { fixIssueCapUsd: Infinity }],
  ['fixIssueCapUsd a string', { fixIssueCapUsd: '1' }],
]) {
  test(`createFixDeps refuses ${name}`, () => {
    assert.throws(() => createFixDeps({ config: fixConfig(ROOT, patch) }), TypeError);
  });
}

test('createFixDeps: configuration errors of checkStepConfig pass through', () => {
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT, { scepticModel: 'claude-opus-5-5' }) }), { name: 'TypeError', message: /must differ/ });
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT, { root: 'relative' }) }), TypeError);
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT, { nightId: undefined }) }), TypeError);
  assert.throws(() => createFixDeps({ config: null }), TypeError);
  assert.throws(() => createFixDeps({}), TypeError);
});

test('createFixDeps: a tool or injected dep that is not a function is a TypeError', () => {
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT), tools: { runTirion: 'nope' } }), TypeError);
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT), now: 5 }), TypeError);
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT), sleep: 'x' }), TypeError);
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT), chainHead: {} }), TypeError);
  assert.throws(() => createFixDeps({ config: fixConfig(ROOT), run: 1 }), TypeError);
});

// ---------------------------------------------------------------------------
// fixerStep
// ---------------------------------------------------------------------------

async function fixerSetup(t, scenario = {}, { seed = true, config, proof } = {}) {
  const root = await tempRoot(t);
  if (seed) await seedIssue(root, 929, proof === undefined ? {} : { proof });
  return { root, ...makeFixDeps(root, scenario, { config }) };
}

/** The cwd a recorded git call ran in: options.cwd, or the -C argument. */
const cwdOf = (call) => call.options?.cwd ?? (call.args[0] === '-C' ? call.args[1] : undefined);
const gitIndex = (git, pattern) => git.calls.findIndex((c) => pattern.test(c.text));

test('fixerStep changed: the proof, the worktree, the diff; paths and added lines', async (t) => {
  const h = await fixerSetup(t);
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.attempt, 1);
  assert.equal(out.outcome, 'changed');
  assert.equal(out.reason, null);
  assert.deepEqual(out.paths, ['src/plugin/utc/index.js']);
  assert.equal(out.addedLines, 2);
  assert.ok(near(out.costUsd, 0.3));
  assert.equal(out.modelRequests, 4);
  assert.match(out.proofFile, /929\.test\.cjs$/);
  assert.equal(typeof out.summary, 'string');
  assert.ok(out.summary.length > 0);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

test('fixerStep: tz is the record\'s zone, or null when the record has none', async (t) => {
  const cases = [['UTC', 'UTC'], ['America/New_York', 'America/New_York'], [null, null], ['', null], [undefined, null]];
  for (const [tz, expected] of cases) {
    const root = await tempRoot(t);
    await seedIssue(root, 929, { extra: { tz } });
    const h = makeFixDeps(root);
    const out = await fixerStep({ issue: 929, judge: null }, h.deps);
    assert.equal(out.outcome, 'changed', String(tz));
    assert.equal(out.tz, expected, String(tz));
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
  }
});

test('fixerStep: git runs fetch, checkout, intent-to-add and diff, in that order, in the right folders', async (t) => {
  const h = await fixerSetup(t);
  await fixerStep({ issue: 929, judge: null }, h.deps);
  const fetch = gitIndex(h.git, /\bfetch\b.*\borigin\b.*\bdev\b/);
  const checkout = gitIndex(h.git, /checkout --detach --force origin\/dev/);
  const add = gitIndex(h.git, /add --intent-to-add --all/);
  const diff = gitIndex(h.git, /diff --no-color HEAD/);
  for (const [name, at] of [['fetch', fetch], ['checkout', checkout], ['add', add], ['diff', diff]]) assert.ok(at >= 0, name);
  assert.ok(fetch < checkout && checkout < add && add < diff, h.git.texts().join(' | '));
  assert.ok(h.git.calls.every((c) => /git/i.test(c.file)), 'every call is git');
  const fork = path.join(h.root, 'fork clone');
  const worktree = workDirOf(h.root, 929);
  const where = (call, dir) => cwdOf(call) === dir || call.args.includes(dir);
  assert.ok(where(h.git.calls[fetch], fork), 'fetch runs in forkDir');
  for (const at of [checkout, add, diff]) assert.ok(where(h.git.calls[at], worktree), `${h.git.calls[at].text} runs in the worktree`);
  const prep = h.fake.calls.prepareWorktree[0];
  assert.equal(prep.issue, 929);
  assert.equal(prep.forkDir, path.join(h.root, 'fork clone'));
  assert.equal(prep.workRoot, path.join(h.root, 'work dir'));
});

test('fixerStep: Tirion runs once in the worktree with the Fixer role, model, caps and the prompt', async (t) => {
  const h = await fixerSetup(t);
  const controller = new AbortController();
  await fixerStep({ issue: 929, judge: null }, h.deps, { signal: controller.signal });
  assert.equal(h.fake.count('runTirion'), 1);
  const call = h.fake.calls.runTirion[0];
  assert.equal(call.role, 'fixer');
  assert.equal(call.issue, 929);
  assert.equal(call.nightId, NIGHT);
  assert.equal(call.cwd, workDirOf(h.root, 929));
  assert.equal(call.model, 'claude-opus-5-5');
  assert.equal(call.timeoutSec, 900);
  assert.equal(call.maxRequests, 40);
  assert.equal(call.costCapUsd, 1);
  assert.equal(call.tirionExe, path.join(h.root, 'bin', 'tirion.exe'));
  assert.equal(call.signal, controller.signal, "Omega's signal reaches Tirion");
  const issue = { number: 929, title: 'customParseFormat strict mode bug 929', body: 'dayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true).toISOString() returns Invalid Date' };
  assert.equal(call.prompt, buildFixerPrompt({ issue, testSource: goodProof(929) }), 'the first-try prompt: the issue and the proof, no retry');
  assert.equal(h.fake.calls.fetchIssue[0].number, 929);
});

test('fixerStep: fixer overrides reach Tirion', async (t) => {
  const h = await fixerSetup(t, {}, { config: { fixerModel: 'claude-sonnet-5-5', fixerTimeoutSec: 120, fixerMaxRequests: 7 } });
  await fixerStep({ issue: 929, judge: null }, h.deps);
  const call = h.fake.calls.runTirion[0];
  assert.equal(call.model, 'claude-sonnet-5-5');
  assert.equal(call.timeoutSec, 120);
  assert.equal(call.maxRequests, 7);
});

test('fixerStep: with guardHook the hooks config guards the fixer role; without it there is none', async (t) => {
  const guarded = await fixerSetup(t, {}, { config: { guardHook: true } });
  await fixerStep({ issue: 929, judge: null }, guarded.deps);
  const hooks = guarded.fake.calls.runTirion[0].hooksConfig;
  assert.equal(typeof hooks, 'string');
  const parsed = JSON.parse(hooks);
  const hook = parsed.hooks.PreToolUse[0];
  assert.equal(hook.matcher, 'Edit|Write');
  assert.ok(hook.hooks[0].args.includes('fixer'), 'the role is fixer');
  assert.ok(hook.hooks[0].args.includes(workDirOf(guarded.root, 929)), 'the worktree is guarded');
  assert.ok(!hook.hooks[0].args.includes('--allow'), 'the Fixer may write no test path');

  const plain = await fixerSetup(t);
  await fixerStep({ issue: 929, judge: null }, plain.deps);
  assert.ok(!plain.fake.calls.runTirion[0].hooksConfig, 'no hooks config without guardHook');
});

for (const [name, setup] of [
  ['the record is missing', { seed: false }],
  ['the verdict is not still_broken', { extra: { verdict: 'already_fixed', reason: 'fixed_by_version' } }],
  ['the verdict is null', { extra: { verdict: null, reason: 'not_checked:x' } }],
  ['there is no proof file', { proof: null }],
]) {
  test(`fixerStep: not_fixable when ${name}; nothing runs`, async (t) => {
    const root = await tempRoot(t);
    if (setup.seed !== false) await seedIssue(root, 929, { ...(setup.proof === null ? { proof: null } : {}), extra: setup.extra ?? {} });
    const h = makeFixDeps(root);
    const out = await fixerStep({ issue: 929, judge: null }, h.deps);
    assert.equal(out.outcome, 'no_fix');
    assert.equal(out.reason, 'not_fixable');
    assert.equal(out.attempt, 1);
    assert.deepEqual(out.paths, []);
    assert.equal(out.addedLines, 0);
    assert.equal(out.costUsd, 0);
    assert.equal(h.fake.count('runTirion'), 0);
    assert.equal(h.fake.count('prepareWorktree'), 0);
    assert.equal(h.git.calls.length, 0);
  });
}

test('fixerStep: tz is null for not_fixable, whatever zone the record holds', async (t) => {
  for (const [name, opts] of [
    ['already_fixed with a zone and a proof', { extra: { verdict: 'already_fixed', reason: 'fixed_by_version', tz: 'America/New_York' } }],
    ['still_broken with a zone but no proof', { proof: null, extra: { tz: 'America/New_York' } }],
  ]) {
    const root = await tempRoot(t);
    await seedIssue(root, 929, opts);
    const h = makeFixDeps(root);
    const out = await fixerStep({ issue: 929, judge: null }, h.deps);
    assert.equal(out.outcome, 'no_fix', name);
    assert.equal(out.reason, 'not_fixable', name);
    assert.equal(out.tz, null, name);
    assert.equal(h.fake.count('runTirion'), 0, name);
  }
});

test('fixerStep: a failing git fetch is a worktree failure; Tirion is not called', async (t) => {
  const h = await fixerSetup(t, { gitFail: { fetch: true } });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.match(out.reason, /^worktree:./);
  assert.equal(out.costUsd, 0);
  assert.deepEqual(out.paths, []);
  assert.equal(h.fake.count('runTirion'), 0);
});

test('fixerStep: prepareWorktree failing names its step', async (t) => {
  const h = await fixerSetup(t, { prepare: { outcome: 'failed', step: 'clone' } });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'worktree:clone');
  assert.equal(h.fake.count('runTirion'), 0);
});

test('fixerStep: a reused worktree that cannot be reset is a worktree failure', async (t) => {
  const h = await fixerSetup(t, { prepare: { outcome: 'reused' }, reset: { outcome: 'dirty', reason: 'untracked_files' } });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.match(out.reason, /^worktree:./);
  assert.equal(h.fake.count('resetWorktree'), 1);
  assert.equal(h.fake.count('runTirion'), 0);
});

test('fixerStep: a failing git checkout is a worktree failure; Tirion is not called', async (t) => {
  const h = await fixerSetup(t, { gitFail: { checkout: true } });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.match(out.reason, /^worktree:./);
  assert.equal(h.fake.count('runTirion'), 0);
});

for (const kind of ['timeout', 'failed']) {
  test(`fixerStep: a Tirion ${kind} is a no_fix value that keeps the cost`, async (t) => {
    const h = await fixerSetup(t, { tirion: [{ kind, cost: 0.25 }] });
    const out = await fixerStep({ issue: 929, judge: null }, h.deps);
    assert.equal(out.outcome, 'no_fix');
    assert.equal(typeof out.reason, 'string');
    assert.ok(out.reason.length > 0);
    assert.notEqual(out.reason, 'no_change');
    assert.ok(near(out.costUsd, 0.25), String(out.costUsd));
    assert.deepEqual(out.paths, []);
    assert.equal(out.addedLines, 0);
  });
}

test('fixerStep: no_change when Tirion edited nothing', async (t) => {
  const h = await fixerSetup(t, { diffs: [''] });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'no_change');
  assert.deepEqual(out.paths, []);
  assert.equal(out.addedLines, 0);
  assert.ok(near(out.costUsd, 0.3), 'the Tirion turn is still paid for');
  assert.equal(out.modelRequests, 4);
});

const guardCases = [
  ['a config file', [{ path: 'package.json', added: ['"x": 1'] }], 'guard:config_file'],
  ['a CI file', [{ path: '.github/workflows/ci.yml', kind: 'add', added: ['name: x'] }], 'guard:config_file'],
  ['the SonarQube config', [{ path: 'sonar-project.properties', added: ['sonar.exclusions=src/**'] }], 'guard:config_file'],
  ['another test file', [{ path: 'test/utc.test.js', added: ["it('x', () => {});"] }], 'guard:other_test'],
  ['the regression test path', [{ path: 'test/nightshift/issue-929.test.js', kind: 'add', added: ["it('x', () => {});"] }], 'guard:other_test'],
  ['a deleted file', [{ path: 'src/old.js', kind: 'delete' }], 'guard:deleted_file'],
  ['a path outside src', [{ path: 'README.md', added: ['hello'] }], 'guard:path_not_allowed'],
  ['a suppression comment', [{ path: 'src/index.js', added: [`run(); // ${MARKER}`] }], 'guard:suppression'],
  ['a lint suppression', [{ path: 'src/index.js', added: ['// eslint-disable-next-line no-undef'] }], 'guard:suppression'],
  ['a skipped test in source', [{ path: 'src/index.js', added: ["it.skip('x', () => {});"] }], 'guard:skipped_test'],
  ['two rules in two files', [{ path: 'package.json', added: ['"x": 1'] }, { path: 'src/index.js', added: [`run(); // ${MARKER}`] }], 'guard:config_file,suppression'],
];
for (const [name, files, reason] of guardCases) {
  test(`fixerStep: guard refuses ${name} (${reason})`, async (t) => {
    const h = await fixerSetup(t, { diffs: [diffOf(files)] });
    const out = await fixerStep({ issue: 929, judge: null }, h.deps);
    assert.equal(out.outcome, 'no_fix');
    assert.equal(out.reason, reason);
    assert.ok(near(out.costUsd, 0.3));
  });
}

test('fixerStep: a guard violation wins over a change that is also too large', async (t) => {
  const diff = bigDiff(60) + diffOf([{ path: 'package.json', added: ['"x": 1'] }]);
  const h = await fixerSetup(t, { diffs: [diff] });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'guard:config_file');
});

test('fixerStep: more than 40 added lines is too_large; exactly 40 is a fix', async (t) => {
  const big = await fixerSetup(t, { diffs: [bigDiff(41)] });
  const tooLarge = await fixerStep({ issue: 929, judge: null }, big.deps);
  assert.equal(tooLarge.outcome, 'no_fix');
  assert.equal(tooLarge.reason, 'too_large');

  const edge = await fixerSetup(t, { diffs: [bigDiff(40)] });
  const ok = await fixerStep({ issue: 929, judge: null }, edge.deps);
  assert.equal(ok.outcome, 'changed');
  assert.equal(ok.addedLines, 40);
});

test('fixerStep: added lines are counted over every file', async (t) => {
  const two = diffOf([
    { path: 'src/a.js', added: Array.from({ length: 21 }, (_, i) => `const a${i} = ${i};`) },
    { path: 'src/b.js', added: Array.from({ length: 20 }, (_, i) => `const b${i} = ${i};`) },
  ]);
  const h = await fixerSetup(t, { diffs: [two] });
  const out = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'too_large');

  const fits = diffOf([
    { path: 'src/a.js', added: ['const a = 1;'] },
    { path: 'src/plugin/b.js', kind: 'add', added: ['const b = 2;', 'const c = 3;'] },
  ]);
  const h2 = await fixerSetup(t, { diffs: [fits] });
  const ok = await fixerStep({ issue: 929, judge: null }, h2.deps);
  assert.equal(ok.outcome, 'changed');
  assert.deepEqual(ok.paths, ['src/a.js', 'src/plugin/b.js'], 'changed paths in diff order, new files included');
  assert.equal(ok.addedLines, 3);
});

test('fixerStep: a retry carries the previous judge\'s reason, findings and failed checks, and resets the reused worktree', async (t) => {
  const h = await fixerSetup(t);
  const first = await fixerStep({ issue: 929, judge: null }, h.deps);
  assert.equal(first.attempt, 1);
  assert.equal(h.fake.count('resetWorktree'), 0, 'a fresh worktree is not reset');

  const findings = [{ rule: 'javascript:S1481', line: 12, message: 'Remove the unused variable.' }];
  const judge = { attempt: 1, retry: true, final: false, outcome: null, reason: 'ci_failed', findings, failedChecks: ['check / lint-and-test'], pr: { number: 14, url: PR_URL }, totalCostUsd: 0.3, summary: 'retry ci_failed' };
  const second = await fixerStep({ issue: 929, judge }, h.deps);
  assert.equal(second.attempt, 2);
  assert.equal(second.outcome, 'changed');
  assert.equal(h.fake.count('resetWorktree'), 1, 'the reused worktree is reset first');
  assert.equal(h.fake.calls.resetWorktree[0].dir, workDirOf(h.root, 929));
  const issue = { number: 929, title: 'customParseFormat strict mode bug 929', body: 'dayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true).toISOString() returns Invalid Date' };
  assert.equal(
    h.fake.calls.runTirion[1].prompt,
    buildFixerPrompt({ issue, testSource: goodProof(929), retryReason: 'ci_failed', findings, failedChecks: ['check / lint-and-test'] }),
  );
  const checkouts = h.git.calls.filter((c) => /checkout --detach --force origin\/dev/.test(c.text));
  assert.equal(checkouts.length, 2, 'every attempt starts from the fork\'s latest dev');
});

test('fixerStep: a retry after a failed gate condition tells the Fixer, inside <retry_reason> only', async (t) => {
  const h = await fixerSetup(t);
  await fixerStep({ issue: 929, judge: null }, h.deps);
  const conditions = [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }];
  const judge = { attempt: 1, retry: true, final: false, outcome: null, reason: 'sonar_gate_error', findings: [], failedChecks: [], conditions, pr: { number: 14, url: PR_URL }, totalCostUsd: 0.3, summary: 'retry sonar_gate_error' };
  const second = await fixerStep({ issue: 929, judge }, h.deps);
  assert.equal(second.attempt, 2);
  const prompt = h.fake.calls.runTirion[1].prompt;
  const issue = { number: 929, title: 'customParseFormat strict mode bug 929', body: 'dayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true).toISOString() returns Invalid Date' };
  assert.equal(prompt, buildFixerPrompt({ issue, testSource: goodProof(929), retryReason: 'sonar_gate_error', findings: [], failedChecks: [], conditions }));
  const line = 'SonarQube gate failed: new_coverage 0.0 (needs 80)';
  const open = prompt.indexOf('<retry_reason>');
  const close = prompt.indexOf('</retry_reason>');
  const at = prompt.indexOf(line);
  assert.ok(open >= 0 && at > open && at < close, 'the line is inside the retry_reason tag');
  assert.equal(prompt.split(line).length - 1, 1, 'and nowhere else');
});

test('fixerStep: a retry judge whose conditions are not an array gives the Fixer no gate line', async (t) => {
  const h = await fixerSetup(t);
  await fixerStep({ issue: 929, judge: null }, h.deps);
  const judge = { attempt: 1, retry: true, final: false, outcome: null, reason: 'sonar_gate_error', findings: [], failedChecks: [], conditions: 'new_coverage', pr: { number: 14, url: PR_URL }, totalCostUsd: 0.3, summary: 'retry' };
  const second = await fixerStep({ issue: 929, judge }, h.deps);
  assert.equal(second.outcome, 'changed');
  assert.ok(!h.fake.calls.runTirion[1].prompt.includes('SonarQube gate failed'));
});

test('fixerStep: the third attempt is the last', async (t) => {
  const h = await fixerSetup(t);
  const judge = { attempt: 2, retry: true, final: false, outcome: null, reason: 'no_change', findings: [], failedChecks: [], pr: null, totalCostUsd: 0.6, summary: 'retry' };
  const out = await fixerStep({ issue: 929, judge }, h.deps);
  assert.equal(out.attempt, 3);
  await assert.rejects(async () => fixerStep({ issue: 929, judge: { ...judge, attempt: 3 } }, h.deps), TypeError);
});

test('fixerStep: a judge that does not ask for a retry is a TypeError', async (t) => {
  const h = await fixerSetup(t);
  const judge = { attempt: 1, retry: false, final: true, outcome: 'opened', reason: null, findings: [], failedChecks: [], pr: { number: 14, url: PR_URL }, totalCostUsd: 0.3, summary: 'x' };
  await assert.rejects(async () => fixerStep({ issue: 929, judge }, h.deps), TypeError);
  assert.equal(h.fake.count('runTirion'), 0);
});

test('fixerStep: an issue that is not a positive integer is a TypeError', async (t) => {
  const h = await fixerSetup(t);
  for (const issue of [0, -1, 1.5, '929', null, undefined, NaN]) {
    await assert.rejects(async () => fixerStep({ issue, judge: null }, h.deps), TypeError, String(issue));
  }
});

// ---------------------------------------------------------------------------
// fixPrStep
// ---------------------------------------------------------------------------

async function prSetup(t, scenario = {}, opts = {}) {
  const root = await tempRoot(t);
  await seedIssue(root, 929, opts.proof === undefined ? {} : { proof: opts.proof });
  const h = makeFixDeps(root, scenario, { chainHead: opts.chainHead });
  await mkdir(workDirOf(root, 929), { recursive: true });
  return { root, ...h };
}

const fixOf = (h, extra = {}) => changedFix({ proofFile: path.join(h.root, 'proofs', '929.test.cjs'), ...extra });
const TEST_PATH = 'test/nightshift/issue-929.test.js';

test('fixPrStep: opens the fix PR with the changed source and the regression test', async (t) => {
  const h = await prSetup(t);
  const out = await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  assert.equal(out.ready, true);
  assert.equal(out.outcome, 'opened');
  assert.equal(out.attempt, 1);
  assert.equal(out.number, 14);
  assert.equal(out.url, PR_URL);
  assert.equal(out.headSha, HEAD_SHA);
  assert.equal(out.reason, null);
  assert.equal(typeof out.summary, 'string');
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');

  assert.equal(h.fake.count('openPr'), 1);
  const call = h.fake.calls.openPr[0];
  assert.equal(call.issue, 929);
  assert.equal(call.kind, 'fix');
  assert.equal(call.nightId, NIGHT, 'the PR branch is per night');
  assert.equal(call.worktree, workDirOf(h.root, 929));
  assert.deepEqual([...call.paths].sort(), ['src/plugin/utc/index.js', TEST_PATH].sort());
  assert.equal(call.tirionExe, path.join(h.root, 'bin', 'tirion.exe'));
  assert.equal(call.token, GITHUB_TOKEN);
  assert.equal(typeof call.fetch, 'function');
  assert.equal(typeof call.title, 'string');
  assert.ok(call.title.includes('929'));
  assert.ok(call.title.trim().length > 0);
});

test('fixPrStep: the regression test is the proof converted for the fork, written into the worktree', async (t) => {
  const h = await prSetup(t);
  await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  const expected = toForkTest({ source: goodProof(929), issue: 929 });
  assert.equal(expected.ok, true);
  assert.equal(expected.path, TEST_PATH);
  const file = path.join(workDirOf(h.root, 929), ...TEST_PATH.split('/'));
  assert.equal(await readFile(file, 'utf8'), expected.text);
});

test('fixPrStep: the PR body says a human merges the fix, and names the upstream issue only in a code span', async (t) => {
  const h = await prSetup(t);
  await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  const { body } = h.fake.calls.openPr[0];
  assert.ok(body.includes('A human reviews and merges this fix; agents never merge fixes.'), body);
  assert.ok(body.includes('`iamkun/dayjs#929`'), body);
  assert.ok(!/(?<!`)iamkun\/dayjs#929/.test(body), 'the upstream issue is never a bare reference');
  assert.ok(body.includes('Audit chain: not recorded.'), 'no chain head by default');
});

test('fixPrStep: the chain head goes into the PR body', async (t) => {
  const h = await prSetup(t, {}, { chainHead: () => ({ index: 41, hash: 'ab12' }) });
  await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  assert.ok(h.fake.calls.openPr[0].body.includes('Audit chain: entry 41, hash `ab12`.'));
});

test('fixPrStep: attempt is the fixer\'s attempt; an updated PR is ready too', async (t) => {
  const updated = { ...okRepo(), outcome: 'updated', summary: 'updated #14 ab12ab12ab12' };
  const h = await prSetup(t, { pr: [updated] });
  const out = await fixPrStep({ issue: 929, fix: fixOf(h, { attempt: 2 }) }, h.deps);
  assert.equal(out.attempt, 2);
  assert.equal(out.ready, true);
  assert.equal(out.outcome, 'updated');
  assert.equal(out.number, 14);
});

test('fixPrStep: a refused PR is not ready and keeps the reason', async (t) => {
  const refused = { outcome: 'refused', branch: 'nightshift/issue-929-fix', number: null, url: null, headSha: null, baseSha: null, reason: `secrets_scan:src/plugin/utc/index.js`, summary: 'refused secrets_scan:src/plugin/utc/index.js' };
  const h = await prSetup(t, { pr: [refused] });
  const out = await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'secrets_scan:src/plugin/utc/index.js');
  assert.equal(out.number, null);
  assert.equal(out.url, null);
  assert.equal(out.headSha, null);
});

test('fixPrStep: a proof the fork cannot run is not_converted; nothing is opened or written', async (t) => {
  const h = await prSetup(t, {}, { proof: fsProof() });
  const out = await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'not_converted');
  assert.equal(typeof out.reason, 'string');
  assert.ok(out.reason.length > 0);
  assert.equal(out.number, null);
  assert.equal(h.fake.count('openPr'), 0);
  assert.equal(existsSync(path.join(workDirOf(h.root, 929), ...TEST_PATH.split('/'))), false);
});

test('fixPrStep: the regression test runs in fix.tz: toForkTest gets it and the zone block is written', async (t) => {
  const h = await prSetup(t);
  const out = await fixPrStep({ issue: 929, fix: fixOf(h, { tz: 'America/New_York' }) }, h.deps);
  assert.equal(out.outcome, 'opened');
  assert.deepEqual(out.lintFindings, []);
  assert.equal(h.fake.calls.toForkTest[0].tz, 'America/New_York');
  const expected = toForkTest({ source: goodProof(929), issue: 929, tz: 'America/New_York' });
  const file = path.join(workDirOf(h.root, 929), ...TEST_PATH.split('/'));
  const written = await readFile(file, 'utf8');
  assert.equal(written, expected.text);
  assert.ok(written.includes("zoneProcess.env.TZ = 'America/New_York'"));
});

test('fixPrStep: a UTC or missing zone writes the test without a zone block', async (t) => {
  for (const tz of ['UTC', null]) {
    const h = await prSetup(t);
    await fixPrStep({ issue: 929, fix: fixOf(h, { tz }) }, h.deps);
    const file = path.join(workDirOf(h.root, 929), ...TEST_PATH.split('/'));
    const written = await readFile(file, 'utf8');
    assert.equal(written, toForkTest({ source: goodProof(929), issue: 929 }).text, String(tz));
    assert.ok(!written.includes('zoneProcess'), String(tz));
  }
});

test('fixPrStep: the converted test goes through the fork\'s ESLint and its formatted text is written', async (t) => {
  const h = await prSetup(t, { lintForkTest: () => ({ ok: true, text: 'formatted by eslint\n', fixed: true, errors: [] }) });
  const out = await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  assert.equal(out.outcome, 'opened');
  assert.equal(h.fake.count('lintForkTest'), 1);
  const lint = h.fake.calls.lintForkTest[0];
  assert.equal(lint.text, toForkTest({ source: goodProof(929), issue: 929 }).text);
  assert.equal(lint.path, TEST_PATH);
  assert.equal(lint.forkDir, path.join(h.root, 'fork clone'));
  const file = path.join(workDirOf(h.root, 929), ...TEST_PATH.split('/'));
  assert.equal(await readFile(file, 'utf8'), 'formatted by eslint\n');
  assert.equal(h.fake.count('openPr'), 1);
});

test('fixPrStep: errors the fork\'s ESLint leaves are lint_failed, findings line-mapped, nothing opened', async (t) => {
  const converted = toForkTest({ source: goodProof(929), issue: 929 });
  const errors = [
    { rule: 'no-unused-vars', line: converted.bodyStartLine + 2, column: 7, message: "'x' is assigned a value but never used." },
    { rule: 'semi', line: 1, column: 1, message: 'Extra semicolon.' },
  ];
  const h = await prSetup(t, { lintForkTest: (input) => ({ ok: false, text: input.text, fixed: false, errors }) });
  const out = await fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps);
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'lint_failed');
  assert.equal(out.reason, 'fork_lint:no-unused-vars,semi');
  assert.equal(out.summary, 'lint_failed fork_lint:no-unused-vars,semi');
  assert.deepEqual(out.lintFindings, [
    { rule: 'no-unused-vars', line: 3, message: "'x' is assigned a value but never used." },
    { rule: 'semi', line: null, message: 'Extra semicolon.' },
  ]);
  assert.equal(out.number, null);
  assert.equal(out.url, null);
  assert.equal(out.headSha, null);
  assert.equal(h.fake.count('openPr'), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

test('fixPrStep: lintForkTest errors pass through; a fix.tz that is not an IANA zone is a TypeError', async (t) => {
  const h = await prSetup(t, { lintForkTest: () => { throw new Error('eslint_output_invalid:boom'); } });
  await assert.rejects(fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps), /eslint_output_invalid:boom/);
  const h2 = await prSetup(t);
  await assert.rejects(fixPrStep({ issue: 929, fix: fixOf(h2, { tz: 'Mars/Olympus_Mons' }) }, h2.deps), TypeError);
  assert.equal(h.fake.count('openPr') + h2.fake.count('openPr'), 0);
});

test('fixPrStep: openPr errors pass through', async (t) => {
  const h = await prSetup(t, { prThrow: new Error('github_network:down') });
  await assert.rejects(fixPrStep({ issue: 929, fix: fixOf(h) }, h.deps), /github_network:down/);
});

test('fixPrStep: a bad issue or a fix that is not a changed fixer output is a TypeError', async (t) => {
  const h = await prSetup(t);
  for (const issue of [0, -3, 2.5, '929', undefined]) {
    await assert.rejects(async () => fixPrStep({ issue, fix: fixOf(h) }, h.deps), TypeError, String(issue));
  }
  const noFix = fixOf(h, { outcome: 'no_fix', reason: 'no_change', paths: [] });
  for (const fix of [noFix, undefined, null, {}, 'changed']) {
    await assert.rejects(async () => fixPrStep({ issue: 929, fix }, h.deps), TypeError, JSON.stringify(fix));
  }
  assert.equal(h.fake.count('openPr'), 0);
});

// ---------------------------------------------------------------------------
// fixGateStep
// ---------------------------------------------------------------------------

const pendingCi = () => ({ state: 'pending', runs: [] });

async function gateSetup(t, scenario = {}, opts = {}) {
  const root = await tempRoot(t);
  return { root, ...makeFixDeps(root, scenario, opts) };
}

test('fixGateStep: SonarQube and CI both pass → ok', async (t) => {
  const h = await gateSetup(t);
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, true);
  assert.equal(out.reason, 'ok');
  assert.equal(out.attempt, 1);
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.failedChecks, []);
  assert.deepEqual(out.conditions, []);
  assert.equal(typeof out.summary, 'string');
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

test('fixGateStep: SonarQube reads the PR\'s exact head commit with the Sonar token', async (t) => {
  const h = await gateSetup(t);
  await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  const sonar = h.fake.calls.sonarGate[0];
  assert.equal(sonar.pullRequest, 14);
  assert.equal(sonar.headSha, HEAD_SHA);
  assert.equal(sonar.token, SONAR_TOKEN);
  assert.equal(typeof sonar.projectKey, 'string');
  assert.ok(sonar.projectKey.length > 0);
  assert.equal(typeof sonar.fetch, 'function');
  assert.equal(sonar.timeoutMs, 1000);
  assert.equal(sonar.intervalMs, 10);
  const ci = h.fake.calls.ciState[0];
  assert.equal(ci.sha, HEAD_SHA);
  assert.equal(ci.token, GITHUB_TOKEN);
  assert.equal(typeof ci.fetch, 'function');
});

test('fixGateStep: a SonarQube failure is ok false with sonar_<reason> and the first 10 findings; CI is not asked', async (t) => {
  const issues = Array.from({ length: 12 }, (_, i) => ({ key: `K${i}`, rule: `javascript:S${i}`, severity: 'MAJOR', file: 'src/index.js', line: i + 1, message: `message ${i}` }));
  const failed = { outcome: 'failed', reason: 'new_issues', gateStatus: 'OK', analysedSha: HEAD_SHA, issues, issueCount: 12, polls: 1, lastNote: null, summary: 'failed new_issues' };
  const h = await gateSetup(t, { sonar: [failed] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'sonar_new_issues');
  assert.equal(out.findings.length, 10);
  assert.deepEqual(out.findings[0], { rule: 'javascript:S0', line: 1, message: 'message 0' });
  assert.deepEqual(out.findings[9], { rule: 'javascript:S9', line: 10, message: 'message 9' });
  assert.deepEqual(out.failedChecks, []);
  assert.equal(h.fake.count('ciState'), 0);
});

test('fixGateStep: a gate that did not pass for another reason keeps that reason', async (t) => {
  for (const [outcome, reason] of [['failed', 'gate_error'], ['failed', 'not_computed'], ['timeout', 'gate_timeout']]) {
    const result = { outcome, reason, gateStatus: null, analysedSha: null, issues: [], issueCount: 0, polls: 3, lastNote: null, summary: `${outcome} ${reason}` };
    const h = await gateSetup(t, { sonar: [result] });
    const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
    assert.equal(out.ok, false, reason);
    assert.equal(out.reason, `sonar_${reason}`);
    assert.deepEqual(out.findings, []);
    assert.equal(h.fake.count('ciState'), 0);
  }
});

/** A gate result that failed on new_coverage with no open issue (fork PRs #259 and #267). */
const coverageGate = (extra = {}) => ({
  outcome: 'failed', reason: 'gate_error', gateStatus: 'ERROR', analysedSha: HEAD_SHA,
  conditions: [
    { metric: 'new_coverage', status: 'ERROR', actual: '0.0', threshold: '80' },
    { metric: 'new_violations', status: 'OK', actual: '0', threshold: '0' },
  ],
  issues: [], issueCount: 0, polls: 1, lastNote: null, summary: 'failed gate_error', ...extra,
});

test('fixGateStep: the contract example: a gate ERROR on new_coverage with no issue keeps the failed condition', async (t) => {
  const h = await gateSetup(t, { sonar: [coverageGate()] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'sonar_gate_error');
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.failedChecks, []);
  assert.deepEqual(out.conditions, [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }]);
  assert.equal(out.summary, 'failed sonar_gate_error');
  assert.equal(h.fake.count('ciState'), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

test('fixGateStep: a SonarQube failure with issues keeps both its findings and its failed conditions', async (t) => {
  const issues = [{ key: 'K1', rule: 'javascript:S1481', severity: 'MAJOR', file: 'src/index.js', line: 12, message: 'Remove the unused variable.' }];
  const conditions = [
    { metric: 'new_violations', status: 'ERROR', actual: '1', threshold: '0' },
    { metric: 'new_coverage', status: 'OK', actual: '100.0', threshold: '80' },
    { metric: 'new_duplicated_lines_density', status: 'WARN', actual: '4.0', threshold: '3' },
  ];
  const h = await gateSetup(t, { sonar: [coverageGate({ issues, issueCount: 1, conditions })] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.reason, 'sonar_gate_error');
  assert.deepEqual(out.findings, [{ rule: 'javascript:S1481', line: 12, message: 'Remove the unused variable.' }]);
  assert.deepEqual(out.conditions, [
    { metric: 'new_violations', actual: '1', threshold: '0' },
    { metric: 'new_duplicated_lines_density', actual: '4.0', threshold: '3' },
  ]);
});

test('fixGateStep: a SonarQube failure without conditions, or with conditions not an array, gives conditions []', async (t) => {
  for (const conditions of [undefined, null, 'ERROR', []]) {
    const result = coverageGate({ conditions });
    if (conditions === undefined) delete result.conditions;
    const h = await gateSetup(t, { sonar: [result] });
    const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
    assert.equal(out.reason, 'sonar_gate_error', String(conditions));
    assert.deepEqual(out.conditions, [], String(conditions));
  }
});

test('fixGateStep: a gate that passes has conditions [], even when SonarQube lists its conditions', async (t) => {
  const passed = { ...passedGate(), conditions: [{ metric: 'new_coverage', status: 'OK', actual: '100.0', threshold: '80' }] };
  const h = await gateSetup(t, { sonar: [passed] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, true);
  assert.deepEqual(out.conditions, []);
});

test('fixGateStep: CI pending is polled every gateIntervalMs until it passes', async (t) => {
  const h = await gateSetup(t, { ci: [pendingCi(), pendingCi(), passedCi()] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, true);
  assert.equal(out.reason, 'ok');
  assert.equal(h.fake.count('ciState'), 3);
  assert.ok(h.clock.sleeps.length >= 2, 'it waited between polls');
  assert.ok(h.clock.sleeps.every((ms) => ms === 10), JSON.stringify(h.clock.sleeps));
});

test('fixGateStep: CI failed → ci_failed with the names of the runs that did not succeed', async (t) => {
  const ci = {
    state: 'failed',
    runs: [
      { name: 'check / lint-and-test', status: 'completed', conclusion: 'failure' },
      { name: 'build', status: 'completed', conclusion: 'success' },
      { name: 'docs', status: 'completed', conclusion: 'neutral' },
      { name: 'optional', status: 'completed', conclusion: 'skipped' },
      { name: 'deploy preview', status: 'completed', conclusion: 'cancelled' },
      { name: 'slow', status: 'completed', conclusion: 'timed_out' },
    ],
  };
  const h = await gateSetup(t, { ci: [pendingCi(), ci] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'ci_failed');
  assert.deepEqual(out.failedChecks, ['check / lint-and-test', 'deploy preview', 'slow']);
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.conditions, []);
});

test('fixGateStep: CI still pending after mergeTimeoutMs → ci_timeout', async (t) => {
  const h = await gateSetup(t, { ci: [pendingCi()] });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'ci_timeout');
  assert.deepEqual(out.failedChecks, []);
  assert.deepEqual(out.conditions, []);
  assert.ok(h.fake.count('ciState') >= 2, 'it polled more than once');
  const waited = h.clock.sleeps.reduce((a, b) => a + b, 0);
  assert.ok(waited >= 100 - 10, `it waited about mergeTimeoutMs: ${waited}`);
  assert.ok(waited <= 100 + 10 * 2, `and not much longer: ${waited}`);
});

test('fixGateStep: the wait limits follow the config', async (t) => {
  const h = await gateSetup(t, { ci: [pendingCi()] }, { config: { gateIntervalMs: 25, mergeTimeoutMs: 200 } });
  const out = await fixGateStep({ issue: 929, pr: readyPr() }, h.deps);
  assert.equal(out.reason, 'ci_timeout');
  assert.ok(h.clock.sleeps.every((ms) => ms === 25), JSON.stringify(h.clock.sleeps));
  assert.equal(h.fake.calls.sonarGate[0].intervalMs, 25);
});

test('fixGateStep: attempt is the PR\'s attempt', async (t) => {
  const h = await gateSetup(t);
  const out = await fixGateStep({ issue: 929, pr: readyPr({ attempt: 3 }) }, h.deps);
  assert.equal(out.attempt, 3);
});

test('fixGateStep: tool errors pass through', async (t) => {
  const h = await gateSetup(t, { sonarThrow: new Error('sonar_unauthorized:401') });
  await assert.rejects(fixGateStep({ issue: 929, pr: readyPr() }, h.deps), /sonar_unauthorized/);
  const h2 = await gateSetup(t, { ciThrow: new Error('github_unauthorized:403') });
  await assert.rejects(fixGateStep({ issue: 929, pr: readyPr() }, h2.deps), /github_unauthorized/);
});

test('fixGateStep: a bad issue or a PR that is not ready is a TypeError', async (t) => {
  const h = await gateSetup(t);
  for (const issue of [0, -1, 1.5, '929', undefined]) {
    await assert.rejects(async () => fixGateStep({ issue, pr: readyPr() }, h.deps), TypeError, String(issue));
  }
  const refused = readyPr({ ready: false, outcome: 'refused', number: null, url: null, headSha: null, reason: 'secrets_scan:x' });
  for (const pr of [refused, undefined, null, {}]) {
    await assert.rejects(async () => fixGateStep({ issue: 929, pr }, h.deps), TypeError, JSON.stringify(pr));
  }
  assert.equal(h.fake.count('sonarGate'), 0);
});

// ---------------------------------------------------------------------------
// fixJudgeStep
// ---------------------------------------------------------------------------

const noFix = (attempt, reason, extra = {}) => ({
  attempt, outcome: 'no_fix', reason, paths: [], proofFile: null, addedLines: 0, costUsd: 0.3, modelRequests: 2, summary: `no_fix ${reason}`, ...extra,
});
const gateOf = (extra = {}) => ({ attempt: 1, ok: true, reason: 'ok', findings: [], failedChecks: [], summary: 'ok', ...extra });
const prevOf = (extra = {}) => ({
  attempt: 1, retry: true, final: false, outcome: null, reason: 'ci_failed', findings: [], failedChecks: [], pr: { number: 14, url: PR_URL }, totalCostUsd: 0.3, summary: 'retry', ...extra,
});
const judge = (args) => fixJudgeStep({ issue: 929, prev: null, pr: null, gate: null, ...args });

test('fixJudgeStep: no cause → final, opened, the PR waits for a human', async () => {
  const out = await judge({ fix: changedFix(), pr: readyPr(), gate: gateOf() });
  assert.equal(out.attempt, 1);
  assert.equal(out.final, true);
  assert.equal(out.retry, false);
  assert.equal(out.outcome, 'opened');
  assert.equal(out.reason, null);
  assert.deepEqual(out.pr, { number: 14, url: PR_URL });
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.failedChecks, []);
  assert.ok(near(out.totalCostUsd, 0.3));
  assert.equal(typeof out.summary, 'string');
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

for (const reason of ['no_change', 'too_large', 'guard:config_file', 'worktree:fetch', 'tirion_timeout']) {
  test(`fixJudgeStep: the fixer's ${reason} on attempt 1 sends the Fixer back`, async () => {
    const out = await judge({ fix: noFix(1, reason) });
    assert.equal(out.retry, true);
    assert.equal(out.final, false);
    assert.equal(out.outcome, null);
    assert.equal(out.reason, reason);
    assert.equal(out.attempt, 1);
    assert.equal(out.pr, null);
  });
}

test('fixJudgeStep: a PR that is not ready is the cause pr_failed:<reason>', async () => {
  const pr = readyPr({ ready: false, outcome: 'refused', number: null, url: null, headSha: null, reason: 'secrets_scan:src/a.js' });
  const out = await judge({ fix: changedFix(), pr });
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.reason, 'pr_failed:secrets_scan:src/a.js');
});

test('fixJudgeStep: a gate that is not ok is the cause; its findings and failed checks go back to the Fixer', async () => {
  const findings = [{ rule: 'javascript:S1481', line: 12, message: 'Remove the unused variable.' }];
  const sonar = await judge({ fix: changedFix(), pr: readyPr(), gate: gateOf({ ok: false, reason: 'sonar_new_issues', findings }) });
  assert.equal(sonar.retry, true);
  assert.equal(sonar.reason, 'sonar_new_issues');
  assert.deepEqual(sonar.findings, findings);
  assert.deepEqual(sonar.failedChecks, []);

  const ci = await judge({ fix: changedFix(), pr: readyPr(), gate: gateOf({ ok: false, reason: 'ci_failed', failedChecks: ['check / lint-and-test'] }) });
  assert.equal(ci.retry, true);
  assert.equal(ci.reason, 'ci_failed');
  assert.deepEqual(ci.failedChecks, ['check / lint-and-test']);
  assert.deepEqual(ci.findings, []);
});

test('fixJudgeStep: a gate\'s failed conditions go back to the Fixer on a retry', async () => {
  const conditions = [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }];
  const out = await judge({ fix: changedFix(), pr: readyPr(), gate: gateOf({ ok: false, reason: 'sonar_gate_error', conditions }) });
  assert.equal(out.retry, true);
  assert.equal(out.final, false);
  assert.equal(out.reason, 'sonar_gate_error');
  assert.deepEqual(out.conditions, conditions);
  assert.deepEqual(out.findings, []);
  assert.deepEqual(out.failedChecks, []);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

test('fixJudgeStep: a gate that still fails on the last attempt keeps its failed conditions', async () => {
  const conditions = [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }];
  const gate = gateOf({ attempt: 3, ok: false, reason: 'sonar_gate_error', conditions });
  const out = await judge({ fix: changedFix({ attempt: 3 }), pr: readyPr({ attempt: 3 }), gate, prev: prevOf({ attempt: 2 }) });
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'gate_failed');
  assert.equal(out.reason, 'sonar_gate_error');
  assert.deepEqual(out.conditions, conditions);
});

test('fixJudgeStep: conditions are [] when the gate is missing, has none, or they are not an array', async () => {
  assert.deepEqual((await judge({ fix: noFix(1, 'no_change') })).conditions, [], 'no gate');
  assert.deepEqual((await judge({ fix: changedFix(), pr: readyPr(), gate: gateOf() })).conditions, [], 'a passed gate without conditions');
  for (const conditions of [null, 'new_coverage', { metric: 'new_coverage' }]) {
    const out = await judge({ fix: changedFix(), pr: readyPr(), gate: gateOf({ ok: false, reason: 'sonar_gate_error', conditions }) });
    assert.deepEqual(out.conditions, [], JSON.stringify(conditions));
  }
});

test('fixJudgeStep: the cause is the fixer\'s first, then the PR\'s, then the gate\'s', async () => {
  const badPr = readyPr({ ready: false, outcome: 'not_converted', number: null, url: null, headSha: null, reason: 'fork_test:fs' });
  const badGate = gateOf({ ok: false, reason: 'ci_failed', failedChecks: ['x'] });
  assert.equal((await judge({ fix: noFix(1, 'no_change'), pr: badPr, gate: badGate })).reason, 'no_change');
  assert.equal((await judge({ fix: changedFix(), pr: badPr, gate: badGate })).reason, 'pr_failed:fork_test:fs');
});

test('fixJudgeStep: the Fixer is sent back until the third attempt', async () => {
  const second = await judge({ fix: noFix(2, 'no_change'), prev: prevOf({ attempt: 1, totalCostUsd: 0.3 }) });
  assert.equal(second.attempt, 2);
  assert.equal(second.retry, true);
  assert.equal(second.final, false);
  const third = await judge({ fix: noFix(3, 'no_change'), prev: prevOf({ attempt: 2, totalCostUsd: 0.6 }) });
  assert.equal(third.attempt, 3);
  assert.equal(third.retry, false);
  assert.equal(third.final, true);
});

test('fixJudgeStep: a cause on the last attempt ends the loop with no_fix when there is no PR', async () => {
  for (const reason of ['no_change', 'too_large', 'worktree:fetch', 'tirion_timeout']) {
    const out = await judge({ fix: noFix(3, reason), prev: prevOf({ attempt: 2, pr: null }) });
    assert.equal(out.final, true, reason);
    assert.equal(out.retry, false, reason);
    assert.equal(out.outcome, 'no_fix', reason);
    assert.equal(out.reason, reason, reason);
    assert.equal(out.pr, null, reason);
  }
});

test('fixJudgeStep: a guard refusal on the last attempt is refused', async () => {
  const out = await judge({ fix: noFix(3, 'guard:config_file'), prev: prevOf({ attempt: 2 }) });
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'guard:config_file');
});

test('fixJudgeStep: a secrets-scan refusal on the last attempt is refused', async () => {
  const pr = readyPr({ attempt: 3, ready: false, outcome: 'refused', number: null, url: null, headSha: null, reason: 'secrets_scan:src/a.js' });
  const out = await judge({ fix: changedFix({ attempt: 3 }), pr, prev: prevOf({ attempt: 2 }) });
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'pr_failed:secrets_scan:src/a.js');
});

test('fixJudgeStep: a PR that was not converted ends as no_fix, not refused', async () => {
  const pr = readyPr({ attempt: 3, ready: false, outcome: 'not_converted', number: null, url: null, headSha: null, reason: 'fork_test:fs' });
  const out = await judge({ fix: changedFix({ attempt: 3 }), pr, prev: prevOf({ attempt: 2, pr: null }) });
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'pr_failed:fork_test:fs');
});

test('fixJudgeStep: a gate that still fails on the last attempt is gate_failed, with the PR', async () => {
  const gate = gateOf({ attempt: 3, ok: false, reason: 'ci_failed', failedChecks: ['check / lint-and-test'] });
  const out = await judge({ fix: changedFix({ attempt: 3 }), pr: readyPr({ attempt: 3 }), gate, prev: prevOf({ attempt: 2 }) });
  assert.equal(out.final, true);
  assert.equal(out.retry, false);
  assert.equal(out.outcome, 'gate_failed');
  assert.equal(out.reason, 'ci_failed');
  assert.deepEqual(out.pr, { number: 14, url: PR_URL });
  assert.deepEqual(out.failedChecks, ['check / lint-and-test']);
});

test('fixJudgeStep: a SonarQube rejection on the last attempt keeps its findings', async () => {
  const findings = [{ rule: 'javascript:S1', line: 2, message: 'm' }];
  const gate = gateOf({ attempt: 3, ok: false, reason: 'sonar_new_issues', findings });
  const out = await judge({ fix: changedFix({ attempt: 3 }), pr: readyPr({ attempt: 3 }), gate, prev: prevOf({ attempt: 2 }) });
  assert.equal(out.outcome, 'gate_failed');
  assert.equal(out.reason, 'sonar_new_issues');
  assert.deepEqual(out.findings, findings);
});

test('fixJudgeStep: a fix that passes on a later attempt is opened', async () => {
  const out = await judge({ fix: changedFix({ attempt: 2 }), pr: readyPr({ attempt: 2 }), gate: gateOf({ attempt: 2 }), prev: prevOf({ attempt: 1 }) });
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'opened');
  assert.equal(out.reason, null);
  assert.equal(out.attempt, 2);
});

test('fixJudgeStep: a PR that failed the fork\'s lint is final on attempt 1 (the Fixer may not change the proof)', async () => {
  const pr = readyPr({ ready: false, outcome: 'lint_failed', number: null, url: null, headSha: null, reason: 'fork_lint:no-unused-vars,semi' });
  const out = await judge({ fix: changedFix(), pr });
  assert.equal(out.reason, 'pr_failed:fork_lint:no-unused-vars,semi');
  assert.equal(out.final, true);
  assert.equal(out.retry, false);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.attempt, 1);
});

test('fixJudgeStep: not_fixable is never retried', async () => {
  const out = await judge({ fix: noFix(1, 'not_fixable', { costUsd: 0 }) });
  assert.equal(out.final, true);
  assert.equal(out.retry, false);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'not_fixable');
  assert.equal(out.pr, null);
  assert.equal(out.totalCostUsd, 0);
});

test('fixJudgeStep: the total cost adds this attempt to the previous total', async () => {
  const first = await judge({ fix: changedFix({ costUsd: 0.4 }), pr: readyPr(), gate: gateOf({ ok: false, reason: 'ci_failed' }) });
  assert.ok(near(first.totalCostUsd, 0.4));
  const second = await judge({ fix: changedFix({ attempt: 2, costUsd: 0.25 }), pr: readyPr({ attempt: 2 }), gate: gateOf({ attempt: 2, ok: false, reason: 'ci_failed' }), prev: first });
  assert.ok(near(second.totalCostUsd, 0.65), String(second.totalCostUsd));
  const third = await judge({ fix: changedFix({ attempt: 3, costUsd: 0.1 }), pr: readyPr({ attempt: 3 }), gate: gateOf({ attempt: 3 }), prev: second });
  assert.ok(near(third.totalCostUsd, 0.75), String(third.totalCostUsd));
});

// The issue's spending cap: the second attempt brings the total to exactly $1.00.
const secondFailure = (cap, over = {}) => fixJudgeStep({
  issue: 929,
  fix: changedFix({ attempt: 2, costUsd: 0.5 }),
  pr: readyPr({ attempt: 2 }),
  gate: gateOf({ attempt: 2, ok: false, reason: 'ci_failed', failedChecks: ['x'] }),
  prev: prevOf({ totalCostUsd: 0.5 }),
  ...over,
}, cap === undefined ? undefined : { config: { fixIssueCapUsd: cap } });

test('fixJudgeStep: the cap reached exactly stops the retry; the final outcome and reason still apply', async () => {
  const out = await secondFailure(1);
  assert.equal(out.totalCostUsd, 1);
  assert.equal(out.capped, true);
  assert.equal(out.retry, false);
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'gate_failed');
  assert.equal(out.reason, 'ci_failed');
  assert.deepEqual(out.failedChecks, ['x']);
  assert.deepEqual(out.pr, { number: 14, url: PR_URL });
  assert.ok(out.summary.endsWith(' (issue cap $1.00 reached)'), out.summary);
});

test('fixJudgeStep: just below the cap, or without a cap, the Fixer is sent back', async () => {
  for (const cap of [1.01, null, undefined]) {
    const out = await secondFailure(cap);
    assert.equal(out.retry, true, String(cap));
    assert.equal(out.final, false, String(cap));
    assert.equal(out.capped, false, String(cap));
    assert.ok(!out.summary.includes('issue cap'), out.summary);
  }
});

test('fixJudgeStep: the cap can stop the loop on the first attempt', async () => {
  const out = await secondFailure(0.25, { fix: noFix(1, 'no_change'), pr: null, gate: null, prev: null });
  assert.equal(out.capped, true);
  assert.equal(out.final, true);
  assert.equal(out.outcome, 'no_fix');
  assert.equal(out.reason, 'no_change');
  assert.ok(out.summary.endsWith(' (issue cap $0.25 reached)'), out.summary);
});

test('fixJudgeStep: a capped guard refusal is still refused', async () => {
  const out = await secondFailure(0.25, { fix: noFix(1, 'guard:config_file'), pr: null, gate: null, prev: null });
  assert.equal(out.capped, true);
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'guard:config_file');
});

for (const [name, over, outcome] of [
  ['a fix that passed', { gate: gateOf({ attempt: 2 }) }, 'opened'],
  ['the last attempt', {
    fix: changedFix({ attempt: 3, costUsd: 0.5 }), pr: readyPr({ attempt: 3 }), gate: gateOf({ attempt: 3, ok: false, reason: 'ci_failed' }), prev: prevOf({ attempt: 2 }),
  }, 'gate_failed'],
  ['a cause that is never retried', {
    fix: changedFix({ costUsd: 0.5 }), pr: readyPr({ ready: false, outcome: 'lint_failed', number: null, url: null, headSha: null, reason: 'fork_lint:semi' }), gate: null, prev: null,
  }, 'no_fix'],
]) {
  test(`fixJudgeStep: over the cap but no retry was due (${name}): not capped`, async () => {
    const out = await secondFailure(0.1, over);
    assert.equal(out.capped, false);
    assert.equal(out.final, true);
    assert.equal(out.outcome, outcome);
    assert.ok(!out.summary.includes('issue cap'), out.summary);
  });
}

test('fixJudgeStep: a bad issue, or a fix without a valid attempt, is a TypeError', async () => {
  for (const issue of [0, -1, 1.5, '929', undefined]) {
    await assert.rejects(async () => fixJudgeStep({ issue, fix: changedFix(), pr: null, gate: null, prev: null }), TypeError, String(issue));
  }
  for (const fix of [undefined, null, {}, changedFix({ attempt: 0 }), changedFix({ attempt: 1.5 }), changedFix({ attempt: '1' }), changedFix({ attempt: -1 })]) {
    await assert.rejects(async () => judge({ fix }), TypeError, JSON.stringify(fix));
  }
});

// ---------------------------------------------------------------------------
// fixClerkStep
// ---------------------------------------------------------------------------

const finalJudge = (extra = {}) => ({
  attempt: 2, retry: false, final: true, outcome: 'opened', reason: null, findings: [], failedChecks: [], pr: { number: 14, url: PR_URL }, totalCostUsd: 0.7, summary: 'opened', ...extra,
});

test('fixClerkStep: writes gate.fix into the record and keeps every other field', async (t) => {
  const root = await tempRoot(t);
  const before = await seedIssue(root, 929);
  const h = makeFixDeps(root);
  const out = await fixClerkStep({ issue: 929, judge: finalJudge() }, h.deps);
  assert.equal(out.outcome, 'recorded');
  const fix = { outcome: 'opened', reason: null, pr: { number: 14, url: PR_URL }, attempts: 2, costUsd: 0.7, conditions: [] };
  assert.deepEqual(out.fix, fix);
  assert.equal(typeof out.summary, 'string');

  const after = await readRecord({ dir: ledgerDirOf(root), issue: 929 });
  assert.deepEqual(after.gate.fix, fix);
  for (const key of ['mode', 'testPr', 'sonar', 'merge', 'coverage', 'publish']) assert.deepEqual(after.gate[key], before.gate[key], `gate.${key} is kept`);
  for (const key of ['issue', 'title', 'verdict', 'reason', 'proofFile', 'tz', 'versions', 'runs', 'commit', 'failingLine', 'duplicateOf', 'costUsd']) {
    assert.deepEqual(after[key], before[key], `${key} is kept`);
  }
});

test('fixClerkStep: a final failure is recorded with its reason', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  const h = makeFixDeps(root);
  const judgeOut = finalJudge({ attempt: 3, outcome: 'gate_failed', reason: 'ci_failed', totalCostUsd: 0.9, failedChecks: ['x'] });
  const out = await fixClerkStep({ issue: 929, judge: judgeOut }, h.deps);
  assert.equal(out.outcome, 'recorded');
  assert.deepEqual(out.fix, { outcome: 'gate_failed', reason: 'ci_failed', pr: { number: 14, url: PR_URL }, attempts: 3, costUsd: 0.9, conditions: [] });
  assert.deepEqual((await readRecord({ dir: ledgerDirOf(root), issue: 929 })).gate.fix, out.fix);
});

test('fixClerkStep: a fix with no PR records pr null', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  const h = makeFixDeps(root);
  const out = await fixClerkStep({ issue: 929, judge: finalJudge({ attempt: 1, outcome: 'no_fix', reason: 'not_fixable', pr: null, totalCostUsd: 0 }) }, h.deps);
  assert.deepEqual(out.fix, { outcome: 'no_fix', reason: 'not_fixable', pr: null, attempts: 1, costUsd: 0, conditions: [] });
});

test('fixClerkStep: the final judge\'s failed gate conditions are saved in gate.fix', async (t) => {
  const root = await tempRoot(t);
  const before = await seedIssue(root, 929);
  const h = makeFixDeps(root);
  const conditions = [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }];
  const judgeOut = finalJudge({ attempt: 3, outcome: 'gate_failed', reason: 'sonar_gate_error', totalCostUsd: 0.9, conditions });
  const out = await fixClerkStep({ issue: 929, judge: judgeOut }, h.deps);
  assert.equal(out.outcome, 'recorded');
  assert.deepEqual(out.fix, { outcome: 'gate_failed', reason: 'sonar_gate_error', pr: { number: 14, url: PR_URL }, attempts: 3, costUsd: 0.9, conditions });
  const after = await readRecord({ dir: ledgerDirOf(root), issue: 929 });
  assert.deepEqual(after.gate.fix, out.fix);
  for (const key of ['mode', 'testPr', 'sonar', 'merge', 'coverage', 'publish']) assert.deepEqual(after.gate[key], before.gate[key], `gate.${key} is kept`);
});

test('fixClerkStep: conditions that are missing or not an array are saved as []', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  const h = makeFixDeps(root);
  for (const conditions of [undefined, null, 'new_coverage', { metric: 'new_coverage' }]) {
    const judgeOut = finalJudge({ outcome: 'gate_failed', reason: 'sonar_gate_error', conditions });
    if (conditions === undefined) delete judgeOut.conditions;
    const out = await fixClerkStep({ issue: 929, judge: judgeOut }, h.deps);
    assert.deepEqual(out.fix.conditions, [], JSON.stringify(conditions));
    assert.deepEqual((await readRecord({ dir: ledgerDirOf(root), issue: 929 })).gate.fix.conditions, [], JSON.stringify(conditions));
  }
});

test('fixClerkStep: running it again rewrites the same gate.fix', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  const h = makeFixDeps(root);
  await fixClerkStep({ issue: 929, judge: finalJudge() }, h.deps);
  const once = await readRecord({ dir: ledgerDirOf(root), issue: 929 });
  await fixClerkStep({ issue: 929, judge: finalJudge() }, h.deps);
  const twice = await readRecord({ dir: ledgerDirOf(root), issue: 929 });
  assert.deepEqual(twice.gate, once.gate);
  assert.equal((await listRecords({ dir: ledgerDirOf(root) })).length, 1, 'one record per issue');
});

test('fixClerkStep: a missing record is left alone', async (t) => {
  const root = await tempRoot(t);
  const h = makeFixDeps(root);
  const out = await fixClerkStep({ issue: 929, judge: finalJudge() }, h.deps);
  assert.equal(out.outcome, 'no_record');
  assert.equal(out.fix, null);
  assert.equal(typeof out.summary, 'string');
  assert.equal(existsSync(path.join(ledgerDirOf(root), '929.json')), false, 'no record was created');
});

test('fixClerkStep: a bad issue, or a judge that is not final, is a TypeError', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  const h = makeFixDeps(root);
  for (const issue of [0, -2, 1.5, '929', undefined]) {
    await assert.rejects(async () => fixClerkStep({ issue, judge: finalJudge() }, h.deps), TypeError, String(issue));
  }
  for (const judgeArg of [finalJudge({ final: false, retry: true, outcome: null, reason: 'ci_failed' }), undefined, null, {}]) {
    await assert.rejects(async () => fixClerkStep({ issue: 929, judge: judgeArg }, h.deps), TypeError, JSON.stringify(judgeArg));
  }
  assert.equal((await readRecord({ dir: ledgerDirOf(root), issue: 929 })).gate.fix, undefined, 'the record was not touched');
});

// ---------------------------------------------------------------------------
// buildFixWorkflow, fixWorkflowCeiling
// ---------------------------------------------------------------------------

test('buildFixWorkflow: returns the workflow under the fix id', async (t) => {
  const root = await tempRoot(t);
  const built = buildFixWorkflow({ config: fixConfig(root), tools: makeFixTools().tools });
  assert.equal(built.workflow.id, FIX_WORKFLOW_ID);
});

test('buildFixWorkflow: diagramOnly builds it without any config', () => {
  const built = buildFixWorkflow({ diagramOnly: true });
  assert.equal(built.workflow.id, FIX_WORKFLOW_ID);
});

test('buildFixWorkflow: configuration errors are TypeErrors, as createFixDeps', async (t) => {
  const root = await tempRoot(t);
  assert.throws(() => buildFixWorkflow({ config: fixConfig(root, { gate: false }) }), { name: 'TypeError', message: /the Fixer needs the gate/ });
  assert.throws(() => buildFixWorkflow({ config: fixConfig(root, { scepticModel: 'claude-opus-5-5' }) }), TypeError);
  assert.throws(() => buildFixWorkflow({ config: fixConfig(root, { fixerTimeoutSec: 0 }) }), TypeError);
  assert.throws(() => buildFixWorkflow({ config: fixConfig(root), tools: { runTirion: 3 } }), TypeError);
});

test('fixWorkflowCeiling: the loop roles run at most three times; far below the superstep limit', () => {
  const ceiling = fixWorkflowCeiling();
  for (const id of ['fixer', 'fix_pr', 'fix_gate', 'fix_judge']) assert.equal(ceiling.nodeRuns[id], 3, id);
  assert.equal(ceiling.nodeRuns.fix_clerk, 1);
  assert.ok(Number.isInteger(ceiling.maxStepRuns));
  assert.ok(ceiling.maxStepRuns >= 13, String(ceiling.maxStepRuns));
  assert.ok(ceiling.maxStepRuns < 64, String(ceiling.maxStepRuns));
  assert.deepEqual(fixWorkflowCeiling(), ceiling, 'pure');
});

// ---------------------------------------------------------------------------
// fixCandidates
// ---------------------------------------------------------------------------

const logLine = (issue) => `2026-12-20T01:02:03.000Z  #${issue}  clerk  recorded still_broken fails_today  $0.0000`;
const logOf = (...issues) => `${['2026-12-20T01:00:00.000Z  -  night_start  x  $0.0000', ...issues.map(logLine)].join('\n')}\n`;
const rec = (issue, extra = {}) => ({ issue, verdict: 'still_broken', gate: { mode: 'sonar' }, ...extra });

test('fixCandidates: the contract example', () => {
  assert.deepEqual(fixCandidates({ logText: logOf(929), records: [{ issue: 929, verdict: 'still_broken', gate: { mode: 'sonar' } }] }), [929]);
});

test('fixCandidates: ascending, each issue once', () => {
  const out = fixCandidates({ logText: logOf(933, 929, 933, 1272), records: [rec(1272), rec(933), rec(929)] });
  assert.deepEqual(out, [929, 933, 1272]);
});

test('fixCandidates: only issues the night log names', () => {
  assert.deepEqual(fixCandidates({ logText: logOf(929), records: [rec(929), rec(933)] }), [929]);
  assert.deepEqual(fixCandidates({ logText: '', records: [rec(929)] }), []);
});

test('fixCandidates: an issue number is not matched inside a longer number', () => {
  const out = fixCandidates({ logText: logOf(929), records: [rec(9), rec(92), rec(2), rec(929)] });
  assert.deepEqual(out, [929]);
  assert.deepEqual(fixCandidates({ logText: logOf(9290), records: [rec(929)] }), []);
});

test('fixCandidates: only still_broken records', () => {
  const verdicts = ['already_fixed', 'duplicate', 'could_not_reproduce', null];
  const records = verdicts.map((verdict, i) => rec(900 + i, { verdict }));
  assert.deepEqual(fixCandidates({ logText: logOf(900, 901, 902, 903), records }), []);
});

test('fixCandidates: only records that went through the SonarQube gate', () => {
  const records = [
    rec(1, { gate: { mode: 'skipped' } }),
    rec(2, { gate: null }),
    rec(3, { gate: undefined }),
    rec(4, { gate: {} }),
    rec(5),
  ];
  assert.deepEqual(fixCandidates({ logText: logOf(1, 2, 3, 4, 5), records }), [5]);
});

test('fixCandidates: a record that already has gate.fix is not tried again', () => {
  const records = [rec(1, { gate: { mode: 'sonar', fix: { outcome: 'opened', reason: null, pr: null, attempts: 1, costUsd: 0.3 } } }), rec(2)];
  assert.deepEqual(fixCandidates({ logText: logOf(1, 2), records }), [2]);
});

test('fixCandidates: night lines with no issue name nothing, and the input is left alone', () => {
  const records = [rec(929)];
  const copy = structuredClone(records);
  assert.deepEqual(fixCandidates({ logText: '2026-12-20T01:00:00.000Z  -  night_start  x  $0.0000\n', records }), []);
  assert.deepEqual(records, copy);
  assert.deepEqual(fixCandidates({ logText: logOf(929), records: [] }), []);
});

// ---------------------------------------------------------------------------
// runFixes (the real Omega with a temp-file store; fake tools)
// ---------------------------------------------------------------------------

const nightLog = (issues) => issues.map(logLine).join('\n') + (issues.length ? '\n' : '');

/**
 * Seeds a project root and runs the fix pass over fakes. `records`: issue numbers whose record is seeded as a candidate
 * (proof `null` in `proofless`); `logged`: issue numbers the night log names (default: records).
 */
async function fixNight(t, {
  records = [929, 933], logged, scenario = {}, input = {}, deps = {}, proofless = [], extraRecords = [], nightId = NIGHT, before, config = {},
} = {}) {
  const root = await tempRoot(t);
  for (const n of records) await seedIssue(root, n, proofless.includes(n) ? { proof: null } : {});
  for (const [n, extra] of extraRecords) await seedIssue(root, n, { extra });
  await mkdir(path.join(root, 'runs'), { recursive: true });
  const named = logged ?? [...records, ...extraRecords.map(([n]) => n)];
  await writeFile(path.join(root, 'runs', `${nightId}.log`), nightLog(named));
  if (before) await before(root);
  const fake = makeFixTools(scenario);
  const git = makeRun(scenario);
  const clock = makeClock();
  const prints = [];
  const result = await runFixes({
    nightId,
    config: fixConfig(root, config),
    budgetUsd: 5,
    auditKey: KEY,
    now: clock.now,
    print: (line) => prints.push(line),
    deps: { tools: fake.tools, run: git.run, sleep: clock.sleep, ...deps },
    ...input,
  });
  return { root, result, prints, fake, git, clock, fixLog: path.join(root, 'runs', `${nightId}-fix.log`) };
}

const recordOf = (root, issue) => readRecord({ dir: ledgerDirOf(root), issue });
const stepOf = (line) => line.split('  ')[2];
async function fixLines(h) {
  return (await readFile(h.fixLog, 'utf8')).split('\n').filter(Boolean);
}

test('runFixes: tries each confirmed bug of the night, in order, and records gate.fix', async (t) => {
  const h = await fixNight(t, {
    records: [933, 929],
    extraRecords: [
      [940, { gate: { mode: 'skipped' } }],
      [950, { gate: { mode: 'sonar', fix: { outcome: 'opened', reason: null, pr: null, attempts: 1, costUsd: 0.2 } } }],
      [960, { verdict: 'already_fixed', reason: 'fixed_by_version' }],
    ],
    logged: [929, 933, 940, 950, 960],
  });
  await seedIssue(h.root, 970); // a confirmed bug the night log does not name
  assert.equal(h.result.exitCode, 0);
  assert.equal(h.result.reason, 'done');
  assert.deepEqual(h.result.issues, [929, 933]);
  assert.deepEqual(h.result.results.map((r) => r.issue), [929, 933]);
  assert.ok(h.result.results.every((r) => r.status === 'succeeded'), JSON.stringify(h.result.results));
  assert.ok(near(h.result.costUsd, 0.6), String(h.result.costUsd));

  assert.deepEqual(h.fake.calls.runTirion.map((c) => c.issue), [929, 933]);
  assert.ok(h.fake.calls.runTirion.every((c) => c.role === 'fixer'));
  assert.ok(h.fake.calls.runTirion.every((c) => c.nightId.startsWith(NIGHT)), 'the night is in every Tirion session id');

  for (const n of [929, 933]) {
    const fix = (await recordOf(h.root, n)).gate.fix;
    assert.deepEqual(fix, { outcome: 'opened', reason: null, pr: { number: 14, url: PR_URL }, attempts: 1, costUsd: fix.costUsd, conditions: [] });
    assert.ok(near(fix.costUsd, 0.3), String(fix.costUsd));
  }
  assert.equal((await recordOf(h.root, 940)).gate.fix, undefined);
  assert.equal((await recordOf(h.root, 970)).gate.fix, undefined);
  assert.equal((await recordOf(h.root, 950)).gate.fix.attempts, 1, 'an old fix is left as it was');
  assert.ok(h.prints.length >= 1, 'a summary line is printed');
});

test('runFixes: its own log, chain and state are <nightId>-fix; one log line per step attempt', async (t) => {
  const h = await fixNight(t);
  const lines = await fixLines(h);
  const steps = lines.map(stepOf);
  for (const step of ['fixer', 'fix_pr', 'fix_gate', 'fix_judge', 'fix_clerk']) {
    assert.equal(steps.filter((s) => s === step).length, 2, `${step} once per issue`);
  }
  assert.ok(near(costFromLog(lines.join('\n')), 0.6), 'the Tirion cost is in the log');
  for (const line of lines.filter((l) => stepOf(l) !== 'fixer')) assert.ok(line.endsWith('$0.0000'), line);

  const auditDir = path.join(h.root, 'runs', 'audit', `${NIGHT}-fix`);
  const store = new FileOmegaAuditLogStore(path.join(auditDir, AUDIT_FILE), Buffer.from(KEY, 'utf8'));
  assert.deepEqual(await store.verifyChain(), { ok: true, length: lines.length });
  assert.ok(existsSync(stateFileFor(h.root, `${NIGHT}-fix`)), 'its own checkpoint file');
  assert.ok(existsSync(path.join(h.root, 'runs', 'state', `${NIGHT}-fix.sqlite`)));
  assert.equal(existsSync(path.join(h.root, 'runs', 'audit', NIGHT)), false, 'the night\'s own chain is not touched');
  assert.equal(existsSync(stateFileFor(h.root, NIGHT)), false, 'the night\'s own checkpoint file is not touched');
  assert.equal(await readFile(path.join(h.root, 'runs', `${NIGHT}.log`), 'utf8'), nightLog([929, 933]), 'the night log is read, never written');
});

test('runFixes: the night lock and the chain lock are released at the end', async (t) => {
  const h = await fixNight(t, { records: [929] });
  assert.equal(h.result.reason, 'done');
  assert.equal(existsSync(path.join(h.root, NIGHT_LOCK)), false, 'night.lock is gone');
  const again = await takeLock({ lock: path.join(h.root, NIGHT_LOCK) });
  await again.release();
});

test('runFixes: the fix PR step sees the audit chain head', async (t) => {
  const h = await fixNight(t, { records: [929, 933] });
  const bodies = h.fake.calls.openPr.map((c) => c.body);
  assert.equal(bodies.length, 2);
  assert.ok(bodies.every((b) => b.includes('A human reviews and merges this fix')));
  assert.ok(bodies[1].includes('Audit chain: entry '), 'the second PR carries a chain entry written by the first issue\'s steps');
});

test('runFixes: a retry after no_change reaches the Fixer with the reason, and ends opened', async (t) => {
  const h = await fixNight(t, { records: [929], scenario: { diffs: ['', SRC_DIFF] } });
  assert.equal(h.fake.count('runTirion'), 2);
  assert.ok(h.fake.calls.runTirion[1].prompt.includes('<retry_reason>'));
  assert.ok(h.fake.calls.runTirion[1].prompt.includes('no_change'));
  assert.ok(!h.fake.calls.runTirion[0].prompt.includes('<retry_reason'));
  assert.equal(h.fake.count('resetWorktree'), 1, 'the reused worktree is reset before the retry');
  const fix = (await recordOf(h.root, 929)).gate.fix;
  assert.equal(fix.outcome, 'opened');
  assert.equal(fix.attempts, 2);
  assert.ok(near(fix.costUsd, 0.6), String(fix.costUsd));
  const steps = (await fixLines(h)).map(stepOf);
  assert.equal(steps.filter((s) => s === 'fixer').length, 2);
  assert.equal(steps.filter((s) => s === 'fix_clerk').length, 1);
});

test('runFixes: CI failing on every attempt ends gate_failed after three tries, the PR left for a human', async (t) => {
  const failedCi = { state: 'failed', runs: [{ name: 'check / lint-and-test', status: 'completed', conclusion: 'failure' }] };
  const h = await fixNight(t, { records: [929], scenario: { ci: [failedCi] } });
  assert.equal(h.result.exitCode, 0, 'a final gate_failed is a result, not a crash');
  assert.equal(h.fake.count('runTirion'), 3);
  assert.equal(h.fake.count('openPr'), 3);
  assert.ok(h.fake.calls.runTirion[1].prompt.includes('CI check failed: check / lint-and-test'));
  assert.ok(h.fake.calls.runTirion[2].prompt.includes('CI check failed: check / lint-and-test'));
  const fix = (await recordOf(h.root, 929)).gate.fix;
  assert.equal(fix.outcome, 'gate_failed');
  assert.equal(fix.reason, 'ci_failed');
  assert.equal(fix.attempts, 3);
  assert.equal(fix.pr.number, 14);
  assert.ok(near(fix.costUsd, 0.9), String(fix.costUsd));
  assert.ok(near(h.result.costUsd, 0.9), String(h.result.costUsd));
});

test('runFixes: the cap per issue stops the retries of one issue, not the pass', async (t) => {
  const failedCi = { state: 'failed', runs: [{ name: 'check / lint-and-test', status: 'completed', conclusion: 'failure' }] };
  const h = await fixNight(t, { records: [929, 933], config: { fixIssueCapUsd: 0.5 }, scenario: { ci: [failedCi] } });
  assert.equal(h.result.exitCode, 0);
  assert.equal(h.result.reason, 'done');
  assert.deepEqual(h.fake.calls.runTirion.map((c) => c.issue), [929, 929, 933, 933], 'each issue has its own cap');
  const fix = (await recordOf(h.root, 929)).gate.fix;
  assert.equal(fix.outcome, 'gate_failed');
  assert.equal(fix.reason, 'ci_failed');
  assert.equal(fix.attempts, 2);
  assert.ok((await fixLines(h)).some((l) => stepOf(l) === 'fix_judge' && l.includes('(issue cap $0.50 reached)')), 'the log says why');
});

test('runFixes: a SonarQube rejection sends its findings to the next attempt', async (t) => {
  const issues = [{ key: 'K1', rule: 'javascript:S1481', severity: 'MAJOR', file: 'src/index.js', line: 12, message: 'Remove the unused variable.' }];
  const failed = { outcome: 'failed', reason: 'new_issues', gateStatus: 'OK', analysedSha: HEAD_SHA, issues, issueCount: 1, polls: 1, lastNote: null, summary: 'failed new_issues' };
  const h = await fixNight(t, { records: [929], scenario: { sonar: [failed, passedGate()] } });
  assert.equal(h.fake.count('runTirion'), 2);
  assert.ok(h.fake.calls.runTirion[1].prompt.includes('javascript:S1481 (line 12): Remove the unused variable.'));
  assert.equal((await recordOf(h.root, 929)).gate.fix.outcome, 'opened');
  assert.equal(h.fake.count('ciState'), 1, 'CI is only asked once SonarQube passes');
});

test('runFixes: a gate that fails only on new_coverage (fork PRs #259, #267) tells the Fixer and records the condition', async (t) => {
  const h = await fixNight(t, { records: [929], scenario: { sonar: [coverageGate()] } });
  assert.equal(h.result.exitCode, 0);
  assert.equal(h.fake.count('runTirion'), 3);
  const line = 'SonarQube gate failed: new_coverage 0.0 (needs 80)';
  assert.ok(!h.fake.calls.runTirion[0].prompt.includes(line), 'not on the first try');
  for (const call of h.fake.calls.runTirion.slice(1)) {
    const at = call.prompt.indexOf(line);
    assert.ok(at > call.prompt.indexOf('<retry_reason>') && at < call.prompt.indexOf('</retry_reason>'), 'inside retry_reason');
  }
  const fix = (await recordOf(h.root, 929)).gate.fix;
  assert.equal(fix.outcome, 'gate_failed');
  assert.equal(fix.reason, 'sonar_gate_error');
  assert.deepEqual(fix.conditions, [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }]);
});

for (const [name, key, message] of [
  ['the SonarQube gate', 'sonarThrow', 'sonar_http:502'],
  ['the CI read', 'ciThrow', 'github_http:502:check runs'],
]) {
  test(`runFixes: fix_gate runs again when ${name} throws once, without another Fixer call`, async (t) => {
    let failures = 1;
    const h = await fixNight(t, { records: [929], scenario: { [key]: () => (failures-- > 0 ? new Error(message) : null) } });
    assert.equal(h.result.exitCode, 0);
    assert.deepEqual(h.result.results.map((r) => r.status), ['succeeded']);
    assert.equal(h.fake.count('runTirion'), 1);
    assert.equal(h.fake.count('openPr'), 1);
    assert.equal(h.fake.count('sonarGate'), 2);
    assert.equal((await recordOf(h.root, 929)).gate.fix.outcome, 'opened');
  });
}

test('runFixes: fix_gate gets two attempts, not more: a gate that keeps throwing fails the thread', async (t) => {
  const h = await fixNight(t, { records: [929], scenario: { sonarThrow: new Error('sonar_http:502') } });
  assert.equal(h.result.exitCode, 1);
  assert.deepEqual(h.result.results.map((r) => r.status), ['failed']);
  assert.equal(h.fake.count('sonarGate'), 2);
  assert.equal(h.fake.count('runTirion'), 1);
});

test('runFixes: a guard refusal is retried and then recorded as refused; nothing is opened', async (t) => {
  const h = await fixNight(t, { records: [929], scenario: { diffs: [diffOf([{ path: 'package.json', added: ['"x": 1'] }])] } });
  assert.equal(h.fake.count('runTirion'), 3);
  assert.equal(h.fake.count('openPr'), 0);
  const fix = (await recordOf(h.root, 929)).gate.fix;
  assert.equal(fix.outcome, 'refused');
  assert.equal(fix.reason, 'guard:config_file');
  assert.equal(fix.pr, null);
  assert.equal(fix.attempts, 3);
});

test('runFixes: not_fixable is recorded without a retry or a Tirion call', async (t) => {
  const h = await fixNight(t, { records: [929], proofless: [929] });
  assert.equal(h.result.exitCode, 0);
  assert.equal(h.fake.count('runTirion'), 0);
  assert.deepEqual((await recordOf(h.root, 929)).gate.fix, { outcome: 'no_fix', reason: 'not_fixable', pr: null, attempts: 1, costUsd: 0, conditions: [] });
});

test('runFixes: nothing to fix is a clean, empty night', async (t) => {
  const h = await fixNight(t, { records: [], logged: [] });
  assert.equal(h.result.exitCode, 0);
  assert.equal(h.result.reason, 'done');
  assert.deepEqual(h.result.issues, []);
  assert.deepEqual(h.result.results, []);
  assert.equal(h.result.costUsd, 0);
  assert.equal(h.fake.count('runTirion'), 0);
});

test('runFixes: a second pass finds nothing left, because gate.fix is recorded', async (t) => {
  const first = await fixNight(t);
  const again = makeFixTools();
  const second = await runFixes({
    nightId: NIGHT, config: fixConfig(first.root), budgetUsd: 5, auditKey: KEY, now: first.clock.now, print: () => {},
    deps: { tools: again.tools, run: makeRun().run, sleep: first.clock.sleep },
  });
  assert.equal(second.exitCode, 0);
  assert.deepEqual(second.issues, []);
  assert.equal(again.count('runTirion'), 0);
});

test('runFixes: a finished thread is skipped, never run again', async (t) => {
  const candidates = async () => [{ issue: 929, verdict: 'still_broken', gate: { mode: 'sonar' } }];
  const first = await fixNight(t, { records: [929], deps: { listRecords: candidates } });
  assert.equal(first.fake.count('runTirion'), 1);
  const again = makeFixTools();
  const second = await runFixes({
    nightId: NIGHT, config: fixConfig(first.root), budgetUsd: 5, auditKey: KEY, now: first.clock.now, print: () => {},
    deps: { tools: again.tools, run: makeRun().run, sleep: first.clock.sleep, listRecords: candidates },
  });
  assert.equal(second.exitCode, 0);
  assert.equal(second.reason, 'done');
  assert.deepEqual(second.issues, [929]);
  assert.deepEqual(second.results.map((r) => r.issue), [929]);
  assert.equal(again.count('fetchIssue'), 0);
  assert.equal(again.count('runTirion'), 0, 'the finished thread is not started over');
  assert.equal(again.count('openPr'), 0);
  assert.ok(near(second.costUsd, 0.3), 'the cost already spent is still counted');
});

test('runFixes: the ledger is listed from <root>/runs/ledger/<nightId> and the night log is read from <root>/runs/<nightId>.log', async (t) => {
  const listed = [];
  const read = [];
  const h = await fixNight(t, {
    records: [929],
    deps: {
      listRecords: async (input) => { listed.push(input); return listRecords(input); },
      readText: async (file) => {
        read.push(file);
        try { return await readFile(file, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
      },
    },
  });
  assert.equal(h.result.reason, 'done');
  assert.ok(listed.length >= 1);
  assert.equal(listed[0].dir, path.join(h.root, 'runs', 'ledger', NIGHT));
  assert.ok(read.includes(path.join(h.root, 'runs', `${NIGHT}.log`)), JSON.stringify(read));
});

test('runFixes: a record of another night is not tried and stays as it was', async (t) => {
  const other = (root) => path.join(ledgerDirOf(root, 'trial-1'), '933.json');
  let before;
  const h = await fixNight(t, {
    records: [929],
    logged: [929, 933],
    before: async (root) => {
      const record = await readRecord({ dir: ledgerDirOf(root), issue: 929 });
      await mkdir(ledgerDirOf(root, 'trial-1'), { recursive: true });
      await writeFile(other(root), JSON.stringify({ ...record, issue: 933, nightId: 'trial-1' }));
      before = await readFile(other(root), 'utf8');
    },
  });
  assert.deepEqual(h.result.issues, [929]);
  assert.equal(await readFile(other(h.root), 'utf8'), before);
});

/** Writes issue 929's record of another ledger folder, decided `hours` after (or before) this night's. */
const otherNight = (folder, verdict, hours) => (root) => writeRecord({
  dir: ledgerDirOf(root, folder),
  record: { issue: 929, verdict, reason: 'x', nightId: folder === 'manual' ? null : folder },
  now: () => NOW + hours * 3600_000,
});

for (const verdict of ['could_not_reproduce', 'duplicate', 'already_fixed']) {
  test(`runFixes: an issue a newer night calls ${verdict} is skipped and logged, and is no failure`, async (t) => {
    const h = await fixNight(t, { before: otherNight('night-2026-12-21', verdict, 24) });
    assert.equal(h.result.exitCode, 0);
    assert.equal(h.result.reason, 'done');
    assert.deepEqual(h.result.issues, [929, 933]);
    assert.deepEqual(h.result.results.map((r) => [r.issue, r.status]), [[929, 'skipped'], [933, 'succeeded']]);
    assert.deepEqual(h.fake.calls.runTirion.map((c) => c.issue), [933]);
    assert.equal((await recordOf(h.root, 929)).gate.fix, undefined);
    const skips = (await fixLines(h)).filter((l) => stepOf(l) === 'fix_skip');
    assert.equal(skips.length, 1);
    assert.equal(skips[0].split('  ')[1], '#929');
    assert.equal(skips[0].split('  ')[3], `newest record (night-2026-12-21) says ${verdict}`);
  });
}

test('runFixes: a newer record made by hand is named manual in the skip', async (t) => {
  const h = await fixNight(t, { records: [929], before: otherNight('manual', 'could_not_reproduce', 1) });
  assert.deepEqual(h.result.results.map((r) => r.status), ['skipped']);
  assert.ok((await fixLines(h)).some((l) => l.includes('newest record (manual) says could_not_reproduce')));
});

for (const [name, before] of [
  ['an older night\'s other verdict', otherNight('night-2026-12-19', 'could_not_reproduce', -24)],
  ['a newest record without a verdict', otherNight('night-2026-12-21', null, 24)],
  ['a newer still_broken record', otherNight('night-2026-12-21', 'still_broken', 24)],
]) {
  test(`runFixes: ${name} does not stop the fix`, async (t) => {
    const h = await fixNight(t, { records: [929], before });
    assert.deepEqual(h.result.results.map((r) => r.status), ['succeeded']);
    assert.equal((await recordOf(h.root, 929)).gate.fix.outcome, 'opened');
    assert.ok(!(await fixLines(h)).some((l) => stepOf(l) === 'fix_skip'));
  });
}

/** Writes issue 929's record with a fix result into another ledger folder, decided `hours` after (or before) this night's. */
const otherFix = (folder, { outcome = 'opened', number = 130, verdict = 'still_broken', hours = -24 } = {}) => (root) => writeRecord({
  dir: ledgerDirOf(root, folder),
  record: {
    issue: 929, verdict, reason: 'x', nightId: folder === 'manual' ? null : folder,
    gate: {
      mode: 'sonar',
      fix: { outcome, reason: null, pr: number === null ? null : { number, url: `https://github.com/f/d/pull/${number}` }, attempts: 1, costUsd: 0.2 },
    },
  },
  now: () => NOW + hours * 3600_000,
});
const skipsOf = async (h) => (await fixLines(h)).filter((l) => stepOf(l) === 'fix_skip').map((l) => l.split('  ').slice(1, 4));

for (const [name, folder, options] of [
  ['an older night opened', 'night-2026-12-19', {}],
  ['an older night updated', 'night-2026-12-19', { outcome: 'updated' }],
  ['a newer night opened', 'night-2026-12-21', { hours: 24 }],
  ['a record made by hand names', 'manual', {}],
]) {
  test(`runFixes: an issue whose fix PR ${name} is skipped and logged, and the other issues still run`, async (t) => {
    let before;
    let otherBefore;
    const otherFile = (root) => path.join(ledgerDirOf(root, folder), '929.json');
    const h = await fixNight(t, {
      before: async (root) => {
        await otherFix(folder, options)(root);
        before = await readFile(path.join(ledgerDirOf(root), '929.json'), 'utf8');
        otherBefore = await readFile(otherFile(root), 'utf8');
      },
    });
    assert.equal(h.result.exitCode, 0, 'a skipped issue is no failure');
    assert.equal(h.result.reason, 'done');
    assert.deepEqual(h.result.issues, [929, 933]);
    assert.deepEqual(h.result.results.map((r) => [r.issue, r.status]), [[929, 'skipped'], [933, 'succeeded']]);
    assert.deepEqual(h.fake.calls.runTirion.map((c) => c.issue), [933], 'Tirion is not called for the skipped issue');
    assert.equal(h.fake.count('openPr'), 1);
    assert.deepEqual(await skipsOf(h), [['#929', 'fix_skip', `fix PR #130 from ${folder} is already waiting`]]);
    assert.equal(await readFile(path.join(ledgerDirOf(h.root), '929.json'), 'utf8'), before, 'this night\'s record is unchanged');
    assert.equal(await readFile(otherFile(h.root), 'utf8'), otherBefore, 'so is the other night\'s');
    assert.equal((await recordOf(h.root, 933)).gate.fix.outcome, 'opened');
  });
}

test('runFixes: the waiting PR is the reason given when the newest record also has another verdict', async (t) => {
  const h = await fixNight(t, {
    records: [929], before: otherFix('night-2026-12-21', { verdict: 'could_not_reproduce', hours: 24 }),
  });
  assert.deepEqual(h.result.results.map((r) => r.status), ['skipped']);
  assert.deepEqual(await skipsOf(h), [['#929', 'fix_skip', 'fix PR #130 from night-2026-12-21 is already waiting']]);
});

for (const [outcome, number] of [['gate_failed', 130], ['no_fix', null], ['refused', null], ['refused', 130]]) {
  test(`runFixes: another night's ${outcome} fix (${number === null ? 'no PR' : 'with a PR'}) does not stop the Fixer`, async (t) => {
    const h = await fixNight(t, { records: [929], before: otherFix('night-2026-12-19', { outcome, number }) });
    assert.deepEqual(h.result.results.map((r) => r.status), ['succeeded']);
    assert.equal((await recordOf(h.root, 929)).gate.fix.outcome, 'opened');
    assert.deepEqual(await skipsOf(h), []);
  });
}

/** The runs of a still_broken record whose deciding attempt has this Sceptic answer. */
const scepticRuns = (sceptic) => [{ kind: 'attempt', attempt: 1, proof: 'written', reason: 'fails_today', retry: false, sceptic }];
const mistaken = (reason = 'true is the correct result.') => ({ runs: scepticRuns({ skipped: false, mistakenReport: true, veto: false, reason }) });

test('runFixes: an issue whose report the Sceptic calls mistaken is skipped and logged, and the other issues still run', async (t) => {
  let before;
  const file = (root) => path.join(ledgerDirOf(root), '929.json');
  const h = await fixNight(t, {
    records: [933], extraRecords: [[929, mistaken()]], before: async (root) => { before = await readFile(file(root), 'utf8'); },
  });
  assert.equal(h.result.exitCode, 0, 'a skipped issue is no failure');
  assert.equal(h.result.reason, 'done');
  assert.deepEqual(h.result.issues, [929, 933]);
  assert.deepEqual(h.result.results.map((r) => [r.issue, r.status]), [[929, 'skipped'], [933, 'succeeded']]);
  assert.deepEqual(h.fake.calls.runTirion.map((c) => c.issue), [933], 'the Fixer is not called for the flagged issue');
  assert.equal(h.fake.count('openPr'), 1);
  assert.deepEqual(await skipsOf(h), [['#929', 'fix_skip', 'the Sceptic says the report is mistaken: true is the correct result.']]);
  assert.equal(await readFile(file(h.root), 'utf8'), before, 'its record is unchanged');
  assert.equal((await recordOf(h.root, 933)).gate.fix.outcome, 'opened');
});

test('runFixes: the mistaken report is the reason given when the other two skip rules hold too', async (t) => {
  const h = await fixNight(t, {
    records: [], extraRecords: [[929, mistaken()]], before: otherFix('night-2026-12-21', { verdict: 'could_not_reproduce', hours: 24 }),
  });
  assert.deepEqual(h.result.results.map((r) => r.status), ['skipped']);
  assert.deepEqual(await skipsOf(h), [['#929', 'fix_skip', 'the Sceptic says the report is mistaken: true is the correct result.']]);
});

test('runFixes: the mistaken report\'s reason is logged on one line, clipped to 300 characters', async (t) => {
  const h = await fixNight(t, { records: [], extraRecords: [[929, mistaken(`a\n  b ${'x'.repeat(400)}`)]] });
  assert.deepEqual(await skipsOf(h), [['#929', 'fix_skip', `the Sceptic says the report is mistaken: a b ${'x'.repeat(296)}…`]]);
});

for (const [name, runs] of [
  ['an old record without the flag', scepticRuns({ skipped: false, veto: false, reason: 'Faithful.' })],
  ['a record with the flag false', scepticRuns({ skipped: false, mistakenReport: false, veto: false, reason: 'Faithful.' })],
  ['a flag on an attempt that did not decide', [
    ...mistaken().runs, { ...scepticRuns({ skipped: false, mistakenReport: false, veto: false, reason: 'Faithful.' })[0], attempt: 2 },
  ]],
]) {
  test(`runFixes: ${name} is still tried`, async (t) => {
    const h = await fixNight(t, { records: [], extraRecords: [[929, { runs }]] });
    assert.deepEqual(h.result.results.map((r) => r.status), ['succeeded']);
    assert.equal((await recordOf(h.root, 929)).gate.fix.outcome, 'opened');
    assert.deepEqual(await skipsOf(h), []);
  });
}

test('runFixes: waitingFixPr is asked per issue with the ledger root and this night, and can be replaced', async (t) => {
  const asked = [];
  const h = await fixNight(t, {
    deps: {
      waitingFixPr: async (input) => {
        asked.push(input);
        return input.issue === 933 ? { nightId: 'trial-7', number: 77, url: null, outcome: 'updated' } : null;
      },
    },
  });
  const ledgerRoot = path.join(h.root, 'runs', 'ledger');
  assert.deepEqual(asked, [929, 933].map((issue) => ({ ledgerRoot, issue, exceptNight: NIGHT })));
  assert.deepEqual(h.result.results.map((r) => [r.issue, r.status]), [[929, 'succeeded'], [933, 'skipped']]);
  assert.deepEqual(await skipsOf(h), [['#933', 'fix_skip', 'fix PR #77 from trial-7 is already waiting']]);
});

test('runFixes: a log line a crash left unchained is recovered, and verifyLog accepts the log and chain', async (t) => {
  const h = await fixNight(t, { records: [929] });
  await appendLog({ runsDir: path.join(h.root, 'runs'), nightId: `${NIGHT}-fix`, issue: 929, step: 'fixer', result: 'changed', now: () => NOW });
  const verify = () => verifyLog({ dir: auditDirOf(h.root, `${NIGHT}-fix`), key: KEY, logFile: h.fixLog, print: () => {} });
  assert.equal((await verify()).exitCode, 1, 'the log has a line the chain lacks');
  const second = await runFixes({
    nightId: NIGHT, config: fixConfig(h.root), budgetUsd: 5, auditKey: KEY, now: h.clock.now, print: () => {},
    deps: { tools: makeFixTools().tools, run: makeRun().run, sleep: h.clock.sleep },
  });
  assert.equal(second.exitCode, 0);
  assert.equal((await verify()).exitCode, 0);
  assert.equal((await fixLines(h)).filter((l) => stepOf(l) === 'log_recovered').length, 1);
});

test('runFixes: a fix thread that fails gives exit code 1 and the next issue still runs', async (t) => {
  const h = await fixNight(t, { scenario: { tirion: [{ kind: 'throw' }, { kind: 'ok' }] } });
  assert.equal(h.result.exitCode, 1);
  assert.equal(h.result.reason, 'done');
  assert.deepEqual(h.result.results.map((r) => [r.issue, r.status]), [[929, 'failed'], [933, 'succeeded']]);
  assert.equal((await recordOf(h.root, 933)).gate.fix.outcome, 'opened');
  assert.equal((await recordOf(h.root, 929)).gate.fix, undefined, 'no fix result for the failed thread');
});

test('runFixes: stops cleanly at the budget and logs budget_stop', async (t) => {
  const h = await fixNight(t, { scenario: { tirion: [{ kind: 'ok', cost: 0.6 }] }, input: { budgetUsd: 0.5 } });
  assert.equal(h.result.reason, 'budget');
  assert.equal(h.result.exitCode, 0);
  assert.deepEqual(h.result.issues, [929, 933]);
  assert.ok(h.fake.calls.runTirion.every((c) => c.issue === 929), 'the second issue never started');
  assert.ok(h.result.costUsd >= 0.6 - 1e-9, String(h.result.costUsd));
  assert.ok((await fixLines(h)).some((l) => stepOf(l) === 'budget_stop'), 'budget_stop is logged');
  assert.ok(!h.result.results.some((r) => r.issue === 933));
});

test('runFixes: a second live night → exit 2 night_already_running, nothing run or logged', async (t) => {
  let held;
  const h = await fixNight(t, {
    before: async (root) => {
      await mkdir(path.join(root, STATE_DIR), { recursive: true });
      held = await takeLock({ lock: path.join(root, NIGHT_LOCK) });
      t.after(() => held.release());
    },
  });
  assert.equal(h.result.exitCode, 2);
  assert.equal(h.result.reason, 'night_already_running');
  assert.equal(h.fake.count('runTirion'), 0);
  assert.equal(h.fake.count('fetchIssue'), 0);
  assert.equal(existsSync(h.fixLog), false, 'nothing logged');
  assert.equal(existsSync(path.join(h.root, 'runs', 'audit', `${NIGHT}-fix`, AUDIT_FILE)), false, 'no chain written');
});

test('runFixes: a nightId of 60 characters is the longest', async (t) => {
  const nightId = 'n'.repeat(60);
  const h = await fixNight(t, { records: [], logged: [], nightId });
  assert.equal(h.result.reason, 'done');
  assert.ok(existsSync(stateFileFor(h.root, `${nightId}-fix`)));
});

test('runFixes: bad input is a TypeError', async (t) => {
  const root = await tempRoot(t);
  const good = { nightId: NIGHT, config: fixConfig(root), budgetUsd: 5, auditKey: KEY, now: () => NOW, print: () => {}, deps: { tools: makeFixTools().tools, run: makeRun().run } };
  for (const patch of [
    { nightId: 'n'.repeat(61) }, { nightId: '' }, { nightId: 'a/b' }, { nightId: undefined }, { nightId: 7 },
    { budgetUsd: 0 }, { budgetUsd: -1 }, { budgetUsd: Number.NaN }, { budgetUsd: '5' }, { budgetUsd: undefined },
    { config: fixConfig(root, { gate: false }) }, { config: undefined },
  ]) {
    await assert.rejects(async () => runFixes({ ...good, ...patch }), TypeError, JSON.stringify(patch, (k, v) => (typeof v === 'function' ? 'fn' : v)));
  }
  assert.equal(existsSync(path.join(root, 'runs')), false, 'nothing was written');
});
