// Black-box tests of src/workflow/fix_workflow.js for the morning pass's retry and the fork lint's stdin, written from the
// JSDoc contracts only (tests by subagent). Fakes for Tirion, GitHub, SonarQube and git; the end-to-end lint test runs the
// real default runner and the real lintForkTest against a stand-in ESLint in a temp fork (never the real one, no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createOmega } from '@future-agi/omega-core';
import { REAL_FIX_TOOLS, buildFixWorkflow, createFixDeps, fixPrStep, fixerStep, runFixes } from '../../src/workflow/fix_workflow.js';
import { FORK_ESLINT_BIN, lintForkTest } from '../../src/tools/fork_lint.js';
import { toForkTest } from '../../src/tools/fork_test.js';
import { defaultRun } from '../../src/tools/worktree.js';
import { readRecord } from '../../src/tools/ledger.js';
import {
  KEY, NIGHT, changedFix, fixConfig, goodProof, ledgerDirOf, makeClock, makeFixDeps, makeFixTools, makeRun, seedIssue, tempRoot,
  workDirOf,
} from '../fixtures/fix/fakes.js';

const TEST_PATH = 'test/nightshift/issue-929.test.js';
const FORMATTED_HEAD = "// formatted by the fork's eslint\n";

// ---------------------------------------------------------------------------
// fixPrStep end to end: createFixDeps' default run (worktree.js's defaultRun) and the real lintForkTest
// ---------------------------------------------------------------------------

// A stand-in for the fork's eslint 4 entry: reads stdin to its end (like `eslint --stdin`), then prints an ESLint JSON
// report whose output is the text with a header line added. The messages come from errors.json beside it, when present.
// It writes what it saw to seen.json beside it.
const FAKE_ESLINT = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const text = Buffer.concat(chunks).toString('utf8');
  const errorsFile = path.join(__dirname, 'errors.json');
  const messages = fs.existsSync(errorsFile) ? JSON.parse(fs.readFileSync(errorsFile, 'utf8')) : [];
  fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify({ text, argv: process.argv.slice(2), cwd: process.cwd() }));
  const errorCount = messages.filter((m) => m.severity === 2).length;
  const filePath = process.argv[process.argv.indexOf('--stdin-filename') + 1];
  const output = ${JSON.stringify(FORMATTED_HEAD)} + text;
  process.stdout.write(JSON.stringify([{ filePath, messages, errorCount, warningCount: messages.length - errorCount, output }]));
  process.exitCode = errorCount > 0 ? 1 : 0;
});
`;

/** A root with #929's record and proof, a temp fork holding the stand-in ESLint, and createFixDeps with no run given. */
async function e2eSetup(t, { messages } = {}) {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  const forkDir = path.join(root, 'fork clone');
  const bin = path.join(forkDir, ...FORK_ESLINT_BIN);
  await mkdir(path.dirname(bin), { recursive: true });
  await writeFile(bin, FAKE_ESLINT);
  if (messages) await writeFile(path.join(path.dirname(bin), 'errors.json'), JSON.stringify(messages));
  await mkdir(workDirOf(root, 929), { recursive: true });
  // Only the network and git tools are fakes: the fake lintForkTest is taken out, so the real one is used.
  const fake = makeFixTools();
  const tools = { ...fake.tools };
  delete tools.lintForkTest;
  const clock = makeClock();
  const deps = createFixDeps({ config: fixConfig(root), tools, now: clock.now, sleep: clock.sleep });
  const seen = async () => JSON.parse(await readFile(path.join(path.dirname(bin), 'seen.json'), 'utf8'));
  return { root, forkDir, fake, deps, seen };
}

const fixOf = (root) => changedFix({ proofFile: path.join(root, 'proofs', '929.test.cjs') });

test('createFixDeps: with no run given, run is worktree.js\'s defaultRun and lintForkTest the real one', async (t) => {
  const { deps } = await e2eSetup(t);
  assert.equal(deps.run, defaultRun);
  assert.equal(deps.tools.lintForkTest, lintForkTest);
  assert.equal(REAL_FIX_TOOLS.lintForkTest, lintForkTest);
});

test('fixPrStep end to end: the fork\'s ESLint gets the test on stdin, finishes well inside its timeout, and its text is written', { timeout: 110_000 }, async (t) => {
  const h = await e2eSetup(t);
  const converted = toForkTest({ source: goodProof(929), issue: 929 });
  assert.equal(converted.ok, true);
  const started = Date.now();
  const out = await fixPrStep({ issue: 929, fix: fixOf(h.root) }, h.deps);
  const took = Date.now() - started;
  assert.ok(took < 30_000, `took ${took} ms: the lint waited for stdin to close (the night-2026-12-21 bug)`);
  assert.equal(out.ready, true, JSON.stringify(out));
  assert.equal(out.outcome, 'opened');
  assert.deepEqual(out.lintFindings, []);

  const seen = await h.seen();
  assert.equal(seen.text, converted.text, 'ESLint read the converted test, whole, on stdin');
  for (const arg of ['--stdin', '--stdin-filename', TEST_PATH, '--fix-dry-run', '--format', 'json']) assert.ok(seen.argv.includes(arg), arg);
  assert.equal(path.resolve(seen.cwd).toLowerCase(), path.resolve(h.forkDir).toLowerCase(), 'ESLint runs in the fork');

  const file = path.join(workDirOf(h.root, 929), ...TEST_PATH.split('/'));
  assert.equal(await readFile(file, 'utf8'), FORMATTED_HEAD + converted.text, 'the formatted text is what is written');
  assert.equal(h.fake.count('openPr'), 1);
  assert.ok(h.fake.calls.openPr[0].paths.includes(TEST_PATH));
});

test('fixPrStep end to end: errors the fork\'s ESLint leaves give lint_failed; nothing is opened', { timeout: 110_000 }, async (t) => {
  const messages = [
    { ruleId: 'no-unused-vars', severity: 2, line: 1, column: 7, message: "'x' is assigned a value but never used." },
    { ruleId: 'no-console', severity: 1, line: 2, column: 1, message: 'Unexpected console statement.' },
  ];
  const h = await e2eSetup(t, { messages });
  const started = Date.now();
  const out = await fixPrStep({ issue: 929, fix: fixOf(h.root) }, h.deps);
  assert.ok(Date.now() - started < 30_000, 'finished well inside the lint timeout');
  assert.equal(out.ready, false);
  assert.equal(out.outcome, 'lint_failed');
  assert.equal(out.reason, 'fork_lint:no-unused-vars');
  assert.equal(out.summary, 'lint_failed fork_lint:no-unused-vars');
  assert.equal(out.lintFindings.length, 1, 'the warning is dropped');
  assert.equal(out.lintFindings[0].rule, 'no-unused-vars');
  assert.equal(out.number, null);
  assert.equal(h.fake.count('openPr'), 0);
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'plain JSON');
});

test('fixPrStep: deps.run is what lintForkTest gets', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  await mkdir(workDirOf(root, 929), { recursive: true });
  const h = makeFixDeps(root);
  await fixPrStep({ issue: 929, fix: fixOf(root) }, h.deps);
  assert.equal(h.fake.count('lintForkTest'), 1);
  assert.equal(h.fake.calls.lintForkTest[0].run, h.deps.run);
  assert.equal(h.fake.calls.lintForkTest[0].run, h.git.run, 'the injected runner');
});

// ---------------------------------------------------------------------------
// fixerStep: args.retry
// ---------------------------------------------------------------------------

async function retrySetup(t) {
  const root = await tempRoot(t);
  await seedIssue(root, 929);
  return root;
}

test('fixerStep: a retry thread\'s Tirion session night is <nightId>-r<retry>, for 1 to 9', async (t) => {
  const root = await retrySetup(t);
  for (let retry = 1; retry <= 9; retry += 1) {
    const h = makeFixDeps(root);
    const out = await fixerStep({ issue: 929, judge: null, retry }, h.deps);
    assert.equal(out.outcome, 'changed', `retry ${retry}`);
    assert.equal(h.fake.count('runTirion'), 1);
    assert.equal(h.fake.calls.runTirion[0].nightId, `${NIGHT}-r${retry}`, `retry ${retry}`);
    assert.equal(h.fake.calls.runTirion[0].role, 'fixer');
  }
});

test('fixerStep: the night itself for retry 0, null or a missing retry', async (t) => {
  const root = await retrySetup(t);
  for (const args of [{ retry: 0 }, { retry: null }, {}, { retry: undefined }]) {
    const h = makeFixDeps(root);
    await fixerStep({ issue: 929, judge: null, ...args }, h.deps);
    assert.equal(h.fake.calls.runTirion[0].nightId, NIGHT, JSON.stringify(args));
  }
});

test('fixerStep: the contract example: retry 1 for #737 uses the night with -r1', async (t) => {
  const root = await tempRoot(t);
  await seedIssue(root, 737);
  const h = makeFixDeps(root);
  await fixerStep({ issue: 737, judge: null, retry: 1 }, h.deps);
  assert.equal(h.fake.calls.runTirion[0].nightId, `${NIGHT}-r1`);
  assert.equal(h.fake.calls.runTirion[0].issue, 737);
});

test('fixerStep: a later attempt on a retry thread keeps the retry\'s night', async (t) => {
  const root = await retrySetup(t);
  const h = makeFixDeps(root);
  await fixerStep({ issue: 929, judge: null, retry: 3 }, h.deps);
  const judge = { attempt: 1, retry: true, final: false, outcome: null, reason: 'no_change', findings: [], failedChecks: [], pr: null, totalCostUsd: 0.3, summary: 'retry no_change' };
  const second = await fixerStep({ issue: 929, judge, retry: 3 }, h.deps);
  assert.equal(second.attempt, 2);
  assert.deepEqual(h.fake.calls.runTirion.map((c) => c.nightId), [`${NIGHT}-r3`, `${NIGHT}-r3`]);
});

test('fixerStep: a retry that is not an integer 0 to 9 is the TypeError; Tirion is not called', async (t) => {
  const root = await retrySetup(t);
  for (const retry of [-1, 10, 1.5, '1', true, false, Number.NaN, Infinity, {}, [1]]) {
    const h = makeFixDeps(root);
    await assert.rejects(
      async () => fixerStep({ issue: 929, judge: null, retry }, h.deps),
      (err) => err instanceof TypeError && err.message === 'retry must be an integer from 0 to 9',
      JSON.stringify(retry),
    );
    assert.equal(h.fake.count('runTirion'), 0, JSON.stringify(retry));
  }
});

// ---------------------------------------------------------------------------
// buildFixWorkflow: the input's retry reaches the fixer
// ---------------------------------------------------------------------------

test('buildFixWorkflow: the workflow input\'s retry reaches the fixer; without it the night is used', async (t) => {
  const root = await retrySetup(t);
  for (const [input, threadId, nightId] of [
    [{ issue: 929, retry: 2 }, 'fix-929-retry-2', `${NIGHT}-r2`],
    [{ issue: 929 }, 'fix-929', NIGHT],
  ]) {
    const fake = makeFixTools();
    const git = makeRun();
    const clock = makeClock();
    const built = buildFixWorkflow({ config: fixConfig(root), tools: fake.tools, run: git.run, now: clock.now, sleep: clock.sleep });
    const app = createOmega({ journal: false });
    await app.runWorkflow(built, input, { threadId });
    assert.equal(fake.count('runTirion'), 1, JSON.stringify(input));
    assert.equal(fake.calls.runTirion[0].nightId, nightId, JSON.stringify(input));
  }
});

// ---------------------------------------------------------------------------
// runFixes: retryFailed
// ---------------------------------------------------------------------------

const logLine = (issue) => `2026-12-20T01:02:03.000Z  #${issue}  clerk  recorded still_broken fails_today  $0.0000`;

async function fixRoot(t, issues = [929, 933]) {
  const root = await tempRoot(t);
  for (const n of issues) await seedIssue(root, n);
  await mkdir(path.join(root, 'runs'), { recursive: true });
  await writeFile(path.join(root, 'runs', `${NIGHT}.log`), `${issues.map(logLine).join('\n')}\n`);
  return root;
}

async function fixPass(root, { tirion = [{ kind: 'ok' }], input = {}, deps = {} } = {}) {
  const fake = makeFixTools({ tirion });
  const git = makeRun();
  const clock = makeClock();
  const result = await runFixes({
    nightId: NIGHT, config: fixConfig(root), budgetUsd: 5, auditKey: KEY, now: clock.now, print: () => {},
    deps: { tools: fake.tools, run: git.run, sleep: clock.sleep, ...deps }, ...input,
  });
  return { result, fake };
}

const fixLog = async (root) => (await readFile(path.join(root, 'runs', `${NIGHT}-fix.log`), 'utf8')).split('\n').filter(Boolean);
const stepOf = (line) => line.split('  ')[2];
const resultOf = (line) => line.split('  ')[3];
const issueStatus = (result) => result.results.map((r) => [r.issue, r.status]);

test('runFixes: without retryFailed (false or missing) a failed fix thread keeps its status and runs nothing', async (t) => {
  const root = await fixRoot(t);
  const first = await fixPass(root, { tirion: [{ kind: 'throw' }, { kind: 'ok' }] });
  assert.deepEqual(issueStatus(first.result), [[929, 'failed'], [933, 'succeeded']]);
  for (const input of [{}, { retryFailed: false }]) {
    const { result, fake } = await fixPass(root, { input });
    // #933 has gate.fix now, so it is no longer a candidate; #929 has none and its thread failed.
    assert.deepEqual(result.issues, [929]);
    assert.deepEqual(issueStatus(result), [[929, 'failed']], JSON.stringify(input));
    assert.equal(result.exitCode, 1);
    assert.equal(fake.count('runTirion'), 0);
  }
  assert.ok(!(await fixLog(root)).some((l) => stepOf(l) === 'fix_retry'));
});

test('runFixes: with retryFailed a failed issue runs again on fix-<n>-retry-1 and is recorded', async (t) => {
  const root = await fixRoot(t);
  await fixPass(root, { tirion: [{ kind: 'throw' }, { kind: 'ok' }] });
  assert.equal((await readRecord({ dir: ledgerDirOf(root), issue: 929 })).gate.fix, undefined);

  const { result, fake } = await fixPass(root, { input: { retryFailed: true } });
  // #933 succeeded and has gate.fix, so it is no longer a candidate.
  assert.deepEqual(result.issues, [929]);
  assert.deepEqual(issueStatus(result), [[929, 'succeeded']]);
  assert.equal(result.exitCode, 0, 'exitCode follows the retried result');
  assert.equal(result.reason, 'done');
  assert.equal(fake.count('runTirion'), 1, 'only the failed issue runs');
  assert.equal(fake.calls.runTirion[0].issue, 929);
  assert.equal(fake.calls.runTirion[0].nightId, `${NIGHT}-r1`, 'a fresh Tirion session for the retry');
  assert.equal((await readRecord({ dir: ledgerDirOf(root), issue: 929 })).gate.fix.outcome, 'opened');

  const retries = (await fixLog(root)).filter((l) => stepOf(l) === 'fix_retry');
  assert.deepEqual(retries.map(resultOf), ['fix-929 failed; retrying on fix-929-retry-1']);
  assert.equal(retries[0].split('  ')[1], '#929');
});

test('runFixes: an issue a skip rule leaves out is not retried', async (t) => {
  const root = await fixRoot(t, [929]);
  await fixPass(root, { tirion: [{ kind: 'throw' }] });
  const newestRecord = async ({ issue }) => ({ issue, nightId: 'night-2026-12-21', verdict: 'already_fixed', reason: 'fixed_by_version' });
  const { result, fake } = await fixPass(root, { input: { retryFailed: true }, deps: { newestRecord } });
  assert.deepEqual(issueStatus(result), [[929, 'skipped']]);
  assert.equal(result.exitCode, 0, 'a skipped issue is no failure');
  assert.equal(fake.count('runTirion'), 0);
  const lines = await fixLog(root);
  assert.ok(!lines.some((l) => stepOf(l) === 'fix_retry'));
  assert.ok(lines.some((l) => stepOf(l) === 'fix_skip'));
});

test('runFixes: retryFailed that is not a boolean is a TypeError and writes nothing', async (t) => {
  const root = await tempRoot(t);
  for (const retryFailed of ['true', 1, 0, null, {}]) {
    await assert.rejects(
      async () => runFixes({
        nightId: NIGHT, config: fixConfig(root), budgetUsd: 5, auditKey: KEY, now: () => 0, print: () => {}, retryFailed,
        deps: { tools: makeFixTools().tools, run: makeRun().run },
      }),
      TypeError,
      JSON.stringify(retryFailed),
    );
  }
  assert.equal(existsSync(path.join(root, 'runs')), false, 'nothing was written');
});
