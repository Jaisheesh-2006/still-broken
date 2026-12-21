// Black-box tests of src/workflow/night.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { FileOmegaAuditLogStore, SqliteWorkflowRunStore, createOmega } from '@future-agi/omega-core';
import {
  LEFTOVER_PATTERN, FINISHED_STATUSES, STATE_DIR, NIGHT_LOCK, stateFileFor, defaultNightId, parseNightArgs, readDevIssues, readNightEnv,
  costFromLog, cleanLeftovers, runNight, backlogIssues, positiveNumber,
} from '../../src/workflow/night.js';
import { pickCandidates } from '../../src/tools/pick_candidates.js';
import * as nightModule from '../../src/workflow/night.js';
import { sessionIdFor } from '../../src/tools/run_tirion.js';
import { buildIssueWorkflow } from '../../src/workflow/issue_workflow.js';
import { DEFAULT_WORK_ROOT } from '../../src/tools/worktree.js';
import { REAL_STEP_TOOLS } from '../../src/workflow/steps.js';
import { openAuditChain, takeLock, auditChainPaths, AUDIT_FILE } from '../../src/tools/audit_chain.js';
import { readRecord } from '../../src/tools/ledger.js';
import { appendLog } from '../../src/tools/log.js';
import { verifyLog } from '../../src/cli/verify_log.js';
import { NOW, GATE_CONFIG, baseConfig, makeTools, tempRoot, npmData, bugIssue, featureIssue } from '../fixtures/workflow/fakes.js';

const execFileAsync = promisify(execFile);
const CRASH_CHILD = fileURLToPath(new URL('../fixtures/workflow/crash_child.js', import.meta.url));
const KEY = '0123456789abcdef-night-key';
const NIGHT = 'night-2026-12-20';
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ---------------------------------------------------------------------------
// constants, defaultNightId
// ---------------------------------------------------------------------------

test('constants', () => {
  assert.equal(LEFTOVER_PATTERN, '--session-id issue-');
  assert.deepEqual([...FINISHED_STATUSES], ['succeeded', 'failed', 'refused']);
  assert.ok(Object.isFrozen(FINISHED_STATUSES));
  assert.equal(STATE_DIR, path.join('runs', 'state'));
  assert.equal(NIGHT_LOCK, path.join('runs', 'state', 'night.lock'));
  assert.equal('STATE_DB' in nightModule, false, 'one checkpoint file per night replaces the single STATE_DB');
});

// ---------------------------------------------------------------------------
// stateFileFor
// ---------------------------------------------------------------------------

test('stateFileFor: the contract example, <root>/runs/state/<nightId>.sqlite', () => {
  const root = path.resolve('C:\\repo');
  assert.equal(stateFileFor(root, 'night-2026-12-21'), path.join(root, 'runs', 'state', 'night-2026-12-21.sqlite'));
  assert.equal(stateFileFor(root, 'night-2026-12-21'), path.join(root, STATE_DIR, 'night-2026-12-21.sqlite'));
});

test('stateFileFor: one file per night', () => {
  const root = path.resolve('C:\\repo root');
  assert.notEqual(stateFileFor(root, 'night-2026-12-20'), stateFileFor(root, 'night-2026-12-21'));
  assert.equal(stateFileFor(root, 'A1._-z'), path.join(root, 'runs', 'state', 'A1._-z.sqlite'));
  assert.equal(stateFileFor(root, 'x'.repeat(64)), path.join(root, 'runs', 'state', `${'x'.repeat(64)}.sqlite`));
});

test('stateFileFor: an invalid nightId is a TypeError naming it', () => {
  const root = path.resolve('C:\\repo');
  for (const bad of ['a/b', '..', '', '-x', '.hidden', 'a b', 'x'.repeat(65)]) {
    assert.throws(() => stateFileFor(root, bad), { name: 'TypeError', message: `invalid nightId: ${bad}` }, bad);
  }
  for (const bad of [undefined, null, 5]) assert.throws(() => stateFileFor(root, bad), TypeError, String(bad));
});

test('defaultNightId is the UTC date', () => {
  assert.equal(defaultNightId(Date.UTC(2026, 11, 20, 1)), 'night-2026-12-20');
  assert.equal(defaultNightId(Date.UTC(2026, 11, 20, 23, 59, 59)), 'night-2026-12-20');
  assert.equal(defaultNightId(Date.UTC(2027, 0, 1, 0, 0, 0)), 'night-2027-01-01');
});

// ---------------------------------------------------------------------------
// parseNightArgs
// ---------------------------------------------------------------------------

test('parseNightArgs: the contract examples', () => {
  assert.deepEqual(parseNightArgs(['--issues', '929,933', '--hours', '2']), {
    ok: true, options: { issues: [929, 933], dev: false, backlog: false, hours: 2, nightId: null, gate: true, hook: true, after: null, dryRun: false },
  });
  assert.deepEqual(parseNightArgs(['--dev', '--night-id', 'trial-1', '--no-gate']), {
    ok: true, options: { issues: null, dev: true, backlog: false, hours: 2, nightId: 'trial-1', gate: false, hook: true, after: null, dryRun: false },
  });
  assert.deepEqual(parseNightArgs(['--issues', '929', '--dev']), { ok: false, error: 'give one of --issues, --dev or --backlog' });
});

test('parseNightArgs: --backlog takes no issues; the gate and the hook are on by default', () => {
  assert.deepEqual(parseNightArgs(['--backlog']), {
    ok: true, options: { issues: null, dev: false, backlog: true, hours: 2, nightId: null, gate: true, hook: true, after: null, dryRun: false },
  });
  assert.deepEqual(parseNightArgs(['--backlog', '--hours', '6.5', '--night-id', 'big-night']).options,
    { issues: null, dev: false, backlog: true, hours: 6.5, nightId: 'big-night', gate: true, hook: true, after: null, dryRun: false });
});

test('parseNightArgs: --no-gate and --no-hook switch only their own option off, in any position', () => {
  assert.equal(parseNightArgs(['--issues', '1', '--no-gate']).options.gate, false);
  assert.equal(parseNightArgs(['--issues', '1', '--no-gate']).options.hook, true);
  assert.equal(parseNightArgs(['--issues', '1', '--no-hook']).options.hook, false);
  assert.equal(parseNightArgs(['--issues', '1', '--no-hook']).options.gate, true);
  const both = parseNightArgs(['--no-hook', '--no-gate', '--backlog']);
  assert.equal(both.ok, true);
  assert.equal(both.options.gate, false);
  assert.equal(both.options.hook, false);
  assert.equal(both.options.backlog, true);
});

test('parseNightArgs: the error text for zero or several of --issues, --dev, --backlog', () => {
  const text = 'give one of --issues, --dev or --backlog';
  for (const argv of [['--issues', '929', '--dev'], ['--dev', '--backlog'], ['--issues', '1', '--backlog'], ['--issues', '1', '--dev', '--backlog'], [], ['--no-gate']]) {
    assert.deepEqual(parseNightArgs(argv), { ok: false, error: text }, JSON.stringify(argv));
  }
});

test('parseNightArgs: order kept, duplicates removed, defaults', () => {
  assert.deepEqual(parseNightArgs(['--issues', '933,929,933']).options,
    { issues: [933, 929], dev: false, backlog: false, hours: 2, nightId: null, gate: true, hook: true, after: null, dryRun: false });
  assert.equal(parseNightArgs(['--issues', '1', '--hours', '0.5']).options.hours, 0.5);
  assert.equal(parseNightArgs(['--issues', '1', '--hours', '24']).options.hours, 24);
  assert.equal(parseNightArgs(['--hours', '3', '--issues', '7']).options.hours, 3);
  assert.equal(parseNightArgs(['--issues', '1', '--night-id', 'A1._-z']).options.nightId, 'A1._-z');
  assert.equal(parseNightArgs(['--issues', '1', '--night-id', 'n'.repeat(64)]).options.nightId, 'n'.repeat(64), '64 characters is the limit');
});

test('parseNightArgs: --after and --dry-run with --backlog', () => {
  const { ok, options } = parseNightArgs(['--backlog', '--after', 'night-2026-12-20', '--dry-run', '--night-id', 'night-2026-12-21']);
  assert.equal(ok, true);
  assert.equal(options.after, 'night-2026-12-20');
  assert.equal(options.dryRun, true);
  assert.equal(options.nightId, 'night-2026-12-21');
  assert.equal(parseNightArgs(['--dry-run', '--backlog']).options.after, null);
  assert.equal(parseNightArgs(['--after', 'trial-1', '--backlog']).options.dryRun, false);
});

test('parseNightArgs: the error texts of --after and --dry-run', () => {
  for (const [argv, error] of [
    [['--dev', '--after', 'night-1'], '--after needs --backlog'],
    [['--issues', '929', '--after', 'night-1'], '--after needs --backlog'],
    [['--dev', '--dry-run'], '--dry-run needs --backlog'],
    [['--issues', '929', '--dry-run'], '--dry-run needs --backlog'],
    [['--backlog', '--after', 'a/b'], 'invalid --after: a/b'],
    [['--backlog', '--after', 'a..b'], 'invalid --after: a..b'],
    [['--backlog', '--after', 'night-1', '--night-id', 'night-1'], '--after must name another night than --night-id'],
  ]) {
    assert.deepEqual(parseNightArgs(argv), { ok: false, error }, JSON.stringify(argv));
  }
});

for (const argv of [
  ['--backlog', '--after'],
  ['--backlog', '--after', '--dry-run'],
  ['--backlog', '--dry-run', 'yes'],
  [],
  ['--hours', '2'],
  ['--issues'],
  ['--issues', '929,abc'],
  ['--issues', '0'],
  ['--issues', '9.5'],
  ['--issues', '-3'],
  ['--issues', '1e3'],
  ['--issues', '929,'],
  ['--issues', '1', '--hours', '0'],
  ['--issues', '1', '--hours', '-1'],
  ['--issues', '1', '--hours', '24.5'],
  ['--issues', '1', '--hours', 'abc'],
  ['--issues', '1', '--hours'],
  ['--issues', '1', '--night-id'],
  ['--issues', '1', '--night-id', '-x'],
  ['--issues', '1', '--night-id', 'a/b'],
  ['--issues', '1', '--night-id', '.hidden'],
  ['--issues', '1', '--night-id', 'n'.repeat(65)],
  ['--issues', '1', '--frobnicate'],
  ['--issues', '1', 'extra'],
  ['--dev', 'extra'],
  ['929'],
  ['--backlog', 'extra'],
  ['--backlog', '--hours', '30'],
  ['--backlog', '--issues'],
  ['--no-gate'],
  ['--no-hook', '--hours', '2'],
  ['--backlog', '--no-gate=1'],
]) {
  test(`parseNightArgs refuses ${JSON.stringify(argv)}`, () => {
    const out = parseNightArgs(argv);
    assert.equal(out.ok, false);
    assert.equal(typeof out.error, 'string');
    assert.ok(out.error.length > 0);
  });
}

// ---------------------------------------------------------------------------
// readDevIssues
// ---------------------------------------------------------------------------

test('readDevIssues: only the issue numbers, in order, duplicates removed', () => {
  assert.deepEqual(readDevIssues('[{"issue":929,"verdict":"x"},{"issue":933}]'), [929, 933]);
  assert.deepEqual(readDevIssues('[{"issue":5},{"issue":3,"note":"n"},{"issue":5}]'), [5, 3]);
  assert.deepEqual(readDevIssues('[]'), []);
});

test('readDevIssues: bad text is a TypeError', () => {
  assert.throws(() => readDevIssues('{"issue":929}'), { name: 'TypeError', message: 'dev.json must be an array' });
  for (const bad of ['not json', '[{"verdict":"x"}]', '[{"issue":0}]', '[{"issue":"929"}]', '[{"issue":9.5}]', '[null]']) {
    assert.throws(() => readDevIssues(bad), TypeError, bad);
  }
});

test('readDevIssues: eval/dev.json gives its issue numbers only', async () => {
  const text = await readFile(fileURLToPath(new URL('../../eval/dev.json', import.meta.url)), 'utf8');
  const expected = [...new Set(JSON.parse(text).map((entry) => entry.issue))];
  const out = readDevIssues(text);
  assert.deepEqual(out, expected);
  assert.ok(out.every((n) => Number.isInteger(n) && n > 0));
});

// ---------------------------------------------------------------------------
// backlogIssues
// ---------------------------------------------------------------------------

const open = (number, createdAt, make = bugIssue) => ({ ...make(number), createdAt });
const backlog = (extra = {}) => backlogIssues({
  devIssues: [929], holdoutIssues: [1272], openIssues: [], npm: npmData(), pickCandidates, ...extra,
});

test('backlogIssues: the contract example: dev, holdout, then open issues oldest first', () => {
  const out = backlog({ openIssues: [open(2000, '2022-01-01T00:00:00Z'), open(1500, '2021-01-01T00:00:00Z')] });
  assert.deepEqual(out, { issues: [929, 1272, 1500, 2000], dev: 1, holdout: 1, recheck: 0, open: 2, dropped: 0, settled: 0 });
});

test('backlogIssues: no open issues leaves the dev and holdout lists in order', () => {
  const out = backlog({ devIssues: [933, 929], holdoutIssues: [1272, 5] });
  assert.deepEqual(out.issues, [933, 929, 1272, 5]);
  assert.equal(out.open, 0);
  assert.equal(out.dropped, 0);
});

test('backlogIssues: an open issue already in dev or holdout is not added twice and not counted as open', () => {
  const out = backlog({
    openIssues: [open(1272, '2020-01-01T00:00:00Z'), open(929, '2020-02-01T00:00:00Z'), open(1500, '2021-01-01T00:00:00Z')],
  });
  assert.deepEqual(out.issues, [929, 1272, 1500]);
  assert.equal(out.open, 1);
  assert.equal(new Set(out.issues).size, out.issues.length);
});

test('backlogIssues: open issues with the same date are ordered by number', () => {
  const at = '2021-05-05T00:00:00Z';
  const out = backlog({ openIssues: [open(1600, at), open(1500, at), open(1550, '2021-01-01T00:00:00Z')] });
  assert.deepEqual(out.issues, [929, 1272, 1550, 1500, 1600]);
});

test('backlogIssues: open issues pickCandidates drops are counted, not added', () => {
  const out = backlog({ openIssues: [open(1500, '2021-01-01T00:00:00Z'), open(3000, '2021-02-01T00:00:00Z', featureIssue)] });
  assert.deepEqual(out.issues, [929, 1272, 1500]);
  assert.equal(out.open, 1);
  assert.equal(out.dropped, 1);
});

test('backlogIssues: pickCandidates is the injected one, given the open issues and npm', () => {
  const seen = [];
  const npm = npmData();
  const spy = (input) => { seen.push(input); return pickCandidates(input); };
  backlog({ npm, pickCandidates: spy, openIssues: [open(1500, '2021-01-01T00:00:00Z')] });
  assert.ok(seen.length >= 1);
  assert.equal(seen[0].npm, npm);
  assert.ok(seen.some((input) => input.issues.some((issue) => issue.number === 1500)));
});

test('backlogIssues: only numbers enter: the result holds nothing but numbers and counts', () => {
  const out = backlog({ openIssues: [open(1500, '2021-01-01T00:00:00Z')] });
  assert.ok(out.issues.every((n) => Number.isInteger(n) && n > 0));
  assert.deepEqual(Object.keys(out).sort(), ['dev', 'dropped', 'holdout', 'issues', 'open', 'recheck', 'settled']);
});

test('backlogIssues: the contract example with after: rechecks after the holdout, settled issues left out', () => {
  const out = backlog({
    openIssues: [open(2000, '2022-01-01T00:00:00Z'), open(1500, '2021-01-01T00:00:00Z')],
    after: { recheck: [961, 929], settled: [929, 961, 1500] },
  });
  assert.deepEqual(out, { issues: [929, 1272, 961, 2000], dev: 1, holdout: 1, recheck: 1, open: 1, dropped: 0, settled: 1 });
});

test('backlogIssues: rechecks keep the order given, and dev, holdout and rechecked open issues are not counted as settled', () => {
  const at = '2021-01-01T00:00:00Z';
  const out = backlog({
    openIssues: [open(929, at), open(1272, at), open(961, at), open(1500, at), open(1600, at), open(3000, at, featureIssue)],
    after: { recheck: [1800, 1272, 961], settled: [929, 961, 1272, 1500, 1800, 3000] },
  });
  assert.deepEqual(out, { issues: [929, 1272, 1800, 961, 1600], dev: 1, holdout: 1, recheck: 2, open: 1, dropped: 1, settled: 1 });
});

test('backlogIssues: after null, or an earlier night with nothing, changes nothing', () => {
  const openIssues = [open(1500, '2021-01-01T00:00:00Z')];
  assert.deepEqual(backlog({ openIssues, after: null }), backlog({ openIssues }));
  assert.deepEqual(backlog({ openIssues, after: { recheck: [], settled: [] } }), backlog({ openIssues }));
});

test('backlogIssues: a bad list in after is a TypeError naming it', () => {
  for (const bad of [undefined, 961, [0], ['961'], [1.5]]) {
    assert.throws(() => backlog({ after: { recheck: bad, settled: [] } }), { name: 'TypeError', message: /after\.recheck/ });
    assert.throws(() => backlog({ after: { recheck: [], settled: bad } }), { name: 'TypeError', message: /after\.settled/ });
  }
});

test('positiveNumber: a finite number above 0 in text, else null', () => {
  assert.equal(positiveNumber('2.5'), 2.5);
  assert.equal(positiveNumber('400'), 400);
  for (const bad of ['0', '-1', '', '  ', 'abc', 'Infinity', 'NaN', undefined, null, 5]) assert.equal(positiveNumber(bad), null, String(bad));
});

for (const [name, patch] of [
  ['devIssues not an array', { devIssues: 929 }],
  ['devIssues holding 0', { devIssues: [0] }],
  ['devIssues holding a string', { devIssues: ['929'] }],
  ['devIssues holding 1.5', { devIssues: [1.5] }],
  ['holdoutIssues not an array', { holdoutIssues: 'x' }],
  ['holdoutIssues holding -1', { holdoutIssues: [-1] }],
  ['openIssues not an array', { openIssues: null }],
  ['pickCandidates not a function', { pickCandidates: 5 }],
]) {
  test(`backlogIssues: ${name} is a TypeError`, () => {
    assert.throws(() => backlog(patch), TypeError);
  });
}

// ---------------------------------------------------------------------------
// readNightEnv
// ---------------------------------------------------------------------------

const ROOT = path.resolve('C:\\repo');
const goodEnv = () => ({
  TIRION_EXE: path.resolve('C:\\t\\tirion.exe'),
  REPRODUCER_MODEL: 'claude-opus-5-5',
  SCEPTIC_MODEL: 'claude-sonnet-5-5',
  TIRION_SESSION_COST_CAP_USD: '1',
  NIGHT_BUDGET_USD: '5',
  AUDIT_LOG_KEY: '0123456789abcdef',
});

test('readNightEnv: the contract example, ready for buildIssueWorkflow', () => {
  const out = readNightEnv(goodEnv(), { root: ROOT });
  assert.equal(out.ok, true);
  assert.deepEqual(out.config, {
    root: ROOT, tirionExe: goodEnv().TIRION_EXE, reproducerModel: 'claude-opus-5-5', scepticModel: 'claude-sonnet-5-5',
    costCapUsd: 1, providerProfile: 'claude-plan', workRoot: DEFAULT_WORK_ROOT,
  });
  assert.ok(!('forkDir' in out.config));
  assert.ok(!('token' in out.config));
  assert.equal(out.nightBudgetUsd, 5);
  assert.equal(out.auditKey, '0123456789abcdef');
  // The env holds no night: runNight adds { ...config, nightId } (checkStepConfig requires one).
  assert.ok(!('nightId' in out.config));
  assert.doesNotThrow(() => buildIssueWorkflow({ config: { ...out.config, nightId: NIGHT } }));
});

test('readNightEnv: optional variables', () => {
  const forkDir = path.resolve('C:\\clones\\dayjs fork');
  const out = readNightEnv({ ...goodEnv(), FORK_DIR: forkDir, TIRION_PROVIDER_PROFILE: 'other', GITHUB_TOKEN: 'ghp_x' }, { root: ROOT });
  assert.equal(out.ok, true);
  assert.equal(out.config.forkDir, forkDir);
  assert.equal(out.config.providerProfile, 'other');
  assert.equal(out.config.token, 'ghp_x');
});

test('readNightEnv: SONAR_TOKEN is read into config; NIGHT_MAX_REQUESTS into maxRequests (null when unset)', () => {
  const plainOut = readNightEnv(goodEnv(), { root: ROOT });
  assert.equal(plainOut.ok, true);
  assert.equal(plainOut.maxRequests, null);
  assert.ok(!('sonarToken' in plainOut.config));
  const out = readNightEnv({ ...goodEnv(), SONAR_TOKEN: 'sqp_secret', GITHUB_TOKEN: 'ghp_x', NIGHT_MAX_REQUESTS: '400' }, { root: ROOT });
  assert.equal(out.ok, true);
  assert.equal(out.config.sonarToken, 'sqp_secret');
  assert.equal(out.config.token, 'ghp_x');
  assert.equal(out.maxRequests, 400);
  assert.equal(typeof out.maxRequests, 'number');
  assert.equal(readNightEnv({ ...goodEnv(), NIGHT_MAX_REQUESTS: '1' }, { root: ROOT }).maxRequests, 1);
});

for (const bad of ['0', '-5', '1.5', 'abc', '4e2x', '']) {
  test(`readNightEnv refuses NIGHT_MAX_REQUESTS ${JSON.stringify(bad)} and names it`, () => {
    const out = readNightEnv({ ...goodEnv(), NIGHT_MAX_REQUESTS: bad }, { root: ROOT });
    // An empty value may count as unset; every other bad value must be refused.
    if (bad === '') {
      assert.ok(out.ok === true ? out.maxRequests === null : out.errors.some((e) => e.includes('NIGHT_MAX_REQUESTS')));
      return;
    }
    assert.equal(out.ok, false);
    assert.ok(out.errors.some((e) => e.includes('NIGHT_MAX_REQUESTS')), JSON.stringify(out.errors));
  });
}

test('readNightEnv: NIGHT_MAX_REQUESTS is checked after the earlier variables, and no secret reaches a message', () => {
  const out = readNightEnv({ ...goodEnv(), AUDIT_LOG_KEY: 'x', NIGHT_MAX_REQUESTS: 'abc', SONAR_TOKEN: 'sqp_very_secret' }, { root: ROOT });
  assert.equal(out.ok, false);
  const audit = out.errors.findIndex((e) => e.includes('AUDIT_LOG_KEY'));
  const requests = out.errors.findIndex((e) => e.includes('NIGHT_MAX_REQUESTS'));
  assert.ok(audit >= 0 && requests > audit, JSON.stringify(out.errors));
  assert.ok(out.errors.every((e) => !e.includes('sqp_very_secret')));
});

test('readNightEnv: equal models are refused with the stated message', () => {
  assert.deepEqual(readNightEnv({ ...goodEnv(), SCEPTIC_MODEL: 'claude-opus-5-5' }, { root: ROOT }),
    { ok: false, errors: ['REPRODUCER_MODEL and SCEPTIC_MODEL must differ'] });
});

test('readNightEnv: every missing required variable is named, in order', () => {
  const out = readNightEnv({}, { root: ROOT });
  assert.equal(out.ok, false);
  const names = ['TIRION_EXE', 'REPRODUCER_MODEL', 'SCEPTIC_MODEL', 'TIRION_SESSION_COST_CAP_USD', 'NIGHT_BUDGET_USD', 'AUDIT_LOG_KEY'];
  const positions = names.map((name) => out.errors.findIndex((e) => e.includes(name)));
  assert.ok(positions.every((p) => p >= 0), JSON.stringify(out.errors));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
});

for (const [name, patch, variable, options = {}] of [
  ['tirion.exe that does not exist', {}, 'TIRION_EXE', { exists: () => false }],
  ['a relative TIRION_EXE', { TIRION_EXE: 'tirion.exe' }, 'TIRION_EXE'],
  ['an empty REPRODUCER_MODEL', { REPRODUCER_MODEL: '' }, 'REPRODUCER_MODEL'],
  ['a cost cap of 0', { TIRION_SESSION_COST_CAP_USD: '0' }, 'TIRION_SESSION_COST_CAP_USD'],
  ['a cost cap that is not a number', { TIRION_SESSION_COST_CAP_USD: 'abc' }, 'TIRION_SESSION_COST_CAP_USD'],
  ['a negative budget', { NIGHT_BUDGET_USD: '-2' }, 'NIGHT_BUDGET_USD'],
  ['a relative FORK_DIR', { FORK_DIR: 'fork' }, 'FORK_DIR'],
]) {
  test(`readNightEnv refuses ${name}`, () => {
    const out = readNightEnv({ ...goodEnv(), ...patch }, { root: ROOT, ...options });
    assert.equal(out.ok, false);
    assert.ok(out.errors.some((e) => e.includes(variable)), JSON.stringify(out.errors));
  });
}

test('readNightEnv: exists is called with TIRION_EXE', () => {
  const seen = [];
  readNightEnv(goodEnv(), { root: ROOT, exists: (f) => { seen.push(f); return true; } });
  assert.ok(seen.includes(goodEnv().TIRION_EXE));
});

test('readNightEnv: a short AUDIT_LOG_KEY is refused without showing the secret', () => {
  const out = readNightEnv({ ...goodEnv(), AUDIT_LOG_KEY: 'short-secret' }, { root: ROOT });
  assert.equal(out.ok, false);
  assert.ok(out.errors.some((e) => e.includes('AUDIT_LOG_KEY')));
  assert.ok(out.errors.every((e) => !e.includes('short-secret')));
});

// ---------------------------------------------------------------------------
// costFromLog
// ---------------------------------------------------------------------------

test('costFromLog sums the cost column', () => {
  assert.ok(near(costFromLog('t  #1  reproducer  written  $0.2100\nt  -  night_start  x  $0.0000\n'), 0.21));
  assert.equal(costFromLog(''), 0);
  assert.ok(near(costFromLog('a  #1  reproducer  w  $0.2000\nb  #1  sceptic  ok  $0.0500\nc  #2  reproducer  w  $1.2500\n'), 1.5));
  assert.equal(costFromLog('garbage line\nt  #1  x  y  $0.21\nt  #1  x  y  0.2100\n'), 0);
  assert.ok(near(costFromLog('t  #1  x  y  $0.3000'), 0.3), 'last line without newline still counts');
});

// ---------------------------------------------------------------------------
// cleanLeftovers
// ---------------------------------------------------------------------------

test('cleanLeftovers: kills by pattern, then resets each issue once, ascending', async () => {
  const workRoot = path.resolve('C:\\work root');
  const run = async () => ({ code: 0, stdout: '', stderr: '' });
  const killCalls = [];
  const resetCalls = [];
  const out = await cleanLeftovers({
    workRoot,
    run,
    killLeftovers: async (input) => {
      killCalls.push(input);
      return {
        found: [
          { pid: 11, commandLine: '"C:\\t\\tirion.exe" --session-id issue-933-sceptic --x' },
          { pid: 12, commandLine: 'tirion.exe --session-id issue-929-reproducer' },
          { pid: 13, commandLine: 'tirion.exe --session-id issue-933-reproducer' },
          { pid: 14, commandLine: 'tirion.exe --session-id issue-1200-reproducer' },
        ],
        killed: [11, 12, 14],
        failed: [{ pid: 13, reason: 'Access is denied.' }],
      };
    },
    resetWorktree: async (input) => {
      resetCalls.push(input);
      if (input.dir.endsWith('issue-933')) throw new Error('locked by a process');
      if (input.dir.endsWith('issue-1200')) return { outcome: 'dirty', dir: input.dir, reason: 'absent' };
      return { outcome: 'clean', dir: input.dir };
    },
  });
  assert.equal(killCalls.length, 1);
  assert.equal(killCalls[0].pattern, LEFTOVER_PATTERN);
  assert.equal(killCalls[0].run, run);
  assert.deepEqual(resetCalls.map((c) => c.dir), [929, 933, 1200].map((n) => path.join(workRoot, `issue-${n}`)));
  assert.ok(resetCalls.every((c) => c.run === run));
  assert.deepEqual(out, {
    found: 4, killed: 3, failed: 1,
    cleaned: [
      { issue: 929, outcome: 'clean' },
      { issue: 933, outcome: 'error', reason: 'locked by a process' },
      { issue: 1200, outcome: 'dirty', reason: 'absent' },
    ],
  });
});

test('cleanLeftovers: session ids that carry the night still name their issue', async () => {
  const workRoot = path.resolve('C:\\work root');
  const resetCalls = [];
  const out = await cleanLeftovers({
    workRoot,
    killLeftovers: async () => ({
      found: [
        { pid: 21, commandLine: `tirion.exe --session-id ${sessionIdFor({ issue: 933, role: 'sceptic', nightId: 'night-2026-12-20' })} --resume-existing` },
        { pid: 22, commandLine: `tirion.exe --session-id ${sessionIdFor({ issue: 929, role: 'reproducer', nightId: 'night-2026-12-21' })}` },
        { pid: 23, commandLine: `tirion.exe --session-id ${sessionIdFor({ issue: 933, role: 'reproducer', nightId: 'trial-1' })}` },
      ],
      killed: [21, 22, 23],
      failed: [],
    }),
    resetWorktree: async (input) => { resetCalls.push(input.dir); return { outcome: 'clean', dir: input.dir }; },
  });
  assert.deepEqual(resetCalls, [929, 933].map((n) => path.join(workRoot, `issue-${n}`)));
  assert.deepEqual(out, { found: 3, killed: 3, failed: 0, cleaned: [{ issue: 929, outcome: 'clean' }, { issue: 933, outcome: 'clean' }] });
});

test('cleanLeftovers: nothing left over', async () => {
  let resets = 0;
  const out = await cleanLeftovers({
    workRoot: path.resolve('C:\\w'),
    killLeftovers: async () => ({ found: [], killed: [], failed: [] }),
    resetWorktree: async () => { resets += 1; return { outcome: 'clean' }; },
  });
  assert.deepEqual(out, { found: 0, killed: 0, failed: 0, cleaned: [] });
  assert.equal(resets, 0);
});

test('cleanLeftovers: a killLeftovers error passes through', async () => {
  await assert.rejects(cleanLeftovers({
    workRoot: path.resolve('C:\\w'),
    killLeftovers: async () => { throw new Error('process listing failed'); },
    resetWorktree: async () => ({ outcome: 'clean' }),
  }), /process listing failed/);
});

// ---------------------------------------------------------------------------
// runNight
// ---------------------------------------------------------------------------

async function nightEnv(t) {
  const root = await tempRoot(t, 'still broken night ');
  return { root, logFile: path.join(root, 'runs', `${NIGHT}.log`), auditDir: path.join(root, 'runs', 'audit', NIGHT) };
}

/** Runs one night with fakes. Returns the result, the printed lines and the leftover calls. */
async function night(env, { tools, input = {}, deps = {}, clock = { now: NOW } } = {}) {
  const prints = [];
  const kills = [];
  const resets = [];
  const result = await runNight({
    issues: [929, 933],
    hours: 2,
    nightId: NIGHT,
    config: baseConfig(env.root),
    nightBudgetUsd: 5,
    auditKey: KEY,
    now: () => clock.now,
    print: (line) => prints.push(line),
    deps: {
      stepTools: tools,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
      killLeftovers: async (i) => { kills.push(i); return { found: [], killed: [], failed: [] }; },
      resetWorktree: async (i) => { resets.push(i); return { outcome: 'clean', dir: i.dir }; },
      timeoutSignal: () => new AbortController().signal,
      ...deps,
    },
    ...input,
  });
  return { result, prints, kills, resets };
}

async function logLines(env) {
  const text = await readFile(env.logFile, 'utf8');
  return text.split('\n').filter(Boolean);
}
const stepOf = (line) => line.split('  ')[2];
const NIGHT_STEPS = new Set(['night_start', 'leftovers', 'issue_start', 'issue_skip', 'issue_end', 'issue_error', 'night_stop']);

test('runNight: two issues done; summary printed and logged; the log and the chain agree', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const { result, prints, kills } = await night(env, { tools: fake.tools });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.counts, { done: 2, skipped: 0, failed: 0, paused: 0, notStarted: 0 });
  assert.deepEqual(result.results, [
    { issue: 929, action: 'start', status: 'succeeded' },
    { issue: 933, action: 'start', status: 'succeeded' },
  ]);
  assert.ok(near(result.costUsd, 0.5), String(result.costUsd));
  const summary = `night ${NIGHT} stopped (done): 2 done, 0 skipped, 0 failed, 0 paused, 0 not started; Tirion $0.5000 of $5.0000`;
  assert.ok(prints.includes(summary), JSON.stringify(prints));
  assert.ok(kills.length >= 1, 'leftovers cleaned on start');
  assert.equal(kills[0].pattern, LEFTOVER_PATTERN);

  const lines = await logLines(env);
  const steps = lines.map(stepOf);
  for (const s of ['night_start', 'leftovers', 'issue_start', 'issue_end', 'night_stop']) assert.ok(steps.includes(s), s);
  assert.equal(steps[0], 'night_start');
  assert.equal(steps.at(-1), 'night_stop');
  assert.ok(lines.at(-1).includes(summary));
  for (const line of lines.filter((l) => NIGHT_STEPS.has(stepOf(l)))) assert.ok(line.endsWith('$0.0000'), line);
  assert.equal(steps.filter((s) => s === 'reproducer').length, 2);
  assert.ok(near(costFromLog(lines.join('\n')), 0.5));
  assert.ok(existsSync(stateFileFor(env.root, NIGHT)), 'the night\'s own checkpoint file');
  assert.ok(!existsSync(path.join(env.root, 'runs', 'state', 'workflow.sqlite')), 'no shared checkpoint file');
  assert.deepEqual(fake.calls.runTirion.map((c) => c.nightId), [NIGHT, NIGHT, NIGHT, NIGHT], 'every Tirion call carries the night');

  const store = new FileOmegaAuditLogStore(path.join(env.auditDir, AUDIT_FILE), Buffer.from(KEY, 'utf8'));
  assert.deepEqual(await store.verifyChain(), { ok: true, length: lines.length });
  const entries = JSON.parse(await readFile(path.join(env.auditDir, AUDIT_FILE), 'utf8')).entries;
  assert.deepEqual(entries.map((e) => e.authorization.fingerprint), lines.map(sha256));
  assert.equal((await readRecord({ dir: path.join(env.root, 'runs', 'ledger', NIGHT), issue: 933 })).verdict, 'still_broken');
});

test('runNight: proofs go under runs/proofs/<nightId>; a seeded proofs/ folder is byte-for-byte unchanged', async (t) => {
  const env = await nightEnv(t);
  const seeded = path.join(env.root, 'proofs', '929.test.cjs');
  await mkdir(path.join(env.root, 'proofs'), { recursive: true });
  await writeFile(seeded, 'committed proof, do not touch\n');
  const fake = makeTools();
  const { result } = await night(env, { tools: fake.tools });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(readdirSync(path.join(env.root, 'proofs')), ['929.test.cjs']);
  assert.equal(await readFile(seeded, 'utf8'), 'committed proof, do not touch\n');
  for (const issue of [929, 933]) {
    assert.ok(existsSync(path.join(env.root, 'runs', 'proofs', NIGHT, `${issue}.test.cjs`)), `proof of ${issue}`);
    const record = await readRecord({ dir: path.join(env.root, 'runs', 'ledger', NIGHT), issue });
    assert.equal(record.proofFile, `runs/proofs/${NIGHT}/${issue}.test.cjs`);
  }
});

test('runNight: a rerun skips finished threads, never reruns them, and keeps counting the cost', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools });
  const again = makeTools();
  const { result } = await night(env, { tools: again.tools });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.results, [
    { issue: 929, action: 'skip', status: 'succeeded' },
    { issue: 933, action: 'skip', status: 'succeeded' },
  ]);
  assert.equal(result.counts.skipped, 2);
  assert.equal(again.count('fetchIssue'), 0);
  assert.equal(again.count('runTirion'), 0);
  assert.ok(near(result.costUsd, 0.5), String(result.costUsd));
  assert.equal((await logLines(env)).filter((l) => stepOf(l) === 'issue_skip').length, 2);
  const store = new FileOmegaAuditLogStore(path.join(env.auditDir, AUDIT_FILE), Buffer.from(KEY, 'utf8'));
  assert.equal((await store.verifyChain()).ok, true, 'the chain stays valid across the restart');
});

test('runNight: a thread killed mid-step is resumed, not restarted', async (t) => {
  const env = await nightEnv(t);
  const dbFile = stateFileFor(env.root, NIGHT);
  const child = await execFileAsync(process.execPath, [CRASH_CHILD, env.root, dbFile, '929'], { timeout: 120000, windowsHide: true })
    .then(() => ({ code: 0 }), (error) => error);
  assert.equal(child.code, 7, `child exit ${child.code}: ${child.stderr ?? ''}`);
  const fake = makeTools();
  const { result } = await night(env, { tools: fake.tools, input: { issues: [929] } });
  assert.deepEqual(result.results, [{ issue: 929, action: 'resume', status: 'succeeded' }]);
  assert.equal(result.exitCode, 0);
  assert.equal(fake.count('fetchIssue'), 0, 'the finished Scout is not rerun');
  const start = (await logLines(env)).find((l) => stepOf(l) === 'issue_start');
  assert.ok(start.includes('resume from') && start.includes('reproducer'), start);
});

test('runNight: a restart with the same nightId resumes the killed thread and repeats no finished step', async (t) => {
  const env = await nightEnv(t);
  const child = await execFileAsync(process.execPath, [CRASH_CHILD, env.root, stateFileFor(env.root, NIGHT), '929'], { timeout: 120000, windowsHide: true })
    .then(() => ({ code: 0 }), (error) => error);
  assert.equal(child.code, 7, `child exit ${child.code}: ${child.stderr ?? ''}`);

  const resumed = makeTools();
  const first = await night(env, { tools: resumed.tools, input: { issues: [929] } });
  assert.deepEqual(first.result.results, [{ issue: 929, action: 'resume', status: 'succeeded' }]);
  assert.equal(resumed.count('fetchIssue'), 0, 'the Scout finished before the kill');
  assert.equal(resumed.count('npmVersions'), 0, 'the Scout finished before the kill');
  assert.equal(resumed.count('runTirion:reproducer'), 1, 'only the killed Reproducer step runs again');
  assert.equal(resumed.count('runTirion:sceptic'), 1);
  assert.equal(resumed.count('writeRecord'), 1);
  assert.ok(resumed.calls.runTirion.every((c) => c.nightId === NIGHT), 'the same night: the same Tirion sessions');

  const again = makeTools();
  const second = await night(env, { tools: again.tools, input: { issues: [929] } });
  assert.deepEqual(second.result.results, [{ issue: 929, action: 'skip', status: 'succeeded' }]);
  for (const name of ['fetchIssue', 'npmVersions', 'prepareWorktree', 'runTirion', 'runRepro', 'writeRecord']) {
    assert.equal(again.count(name), 0, `${name} is not called for a finished thread`);
  }
});

test('runNight: the same issue in two nights: two state files, the second night starts it afresh in new Tirion sessions', async (t) => {
  const env = await nightEnv(t);
  const SECOND = 'night-2026-12-21';
  const firstTools = makeTools();
  const first = await night(env, { tools: firstTools.tools, input: { issues: [929] } });
  assert.deepEqual(first.result.results, [{ issue: 929, action: 'start', status: 'succeeded' }]);

  const secondTools = makeTools();
  // The config still says NIGHT: runNight's own nightId wins ({ ...config, nightId }).
  const second = await night(env, { tools: secondTools.tools, input: { issues: [929], nightId: SECOND } });
  assert.equal(second.result.exitCode, 0);
  assert.deepEqual(second.result.results, [{ issue: 929, action: 'start', status: 'succeeded' }], 'not skipped');
  assert.equal(second.result.counts.skipped, 0);
  assert.equal(secondTools.count('fetchIssue'), 1, 'the Scout runs again in the new night');
  assert.equal(secondTools.count('runTirion:reproducer'), 1);
  assert.equal(secondTools.count('runTirion:sceptic'), 1);
  assert.ok(near(second.result.costUsd, 0.25), `the second night counts only its own log: ${second.result.costUsd}`);

  assert.ok(existsSync(stateFileFor(env.root, NIGHT)));
  assert.ok(existsSync(stateFileFor(env.root, SECOND)));
  assert.notEqual(stateFileFor(env.root, NIGHT), stateFileFor(env.root, SECOND));

  assert.ok(firstTools.calls.runTirion.every((c) => c.nightId === NIGHT));
  assert.ok(secondTools.calls.runTirion.every((c) => c.nightId === SECOND));
  const sessions = (fake) => fake.calls.runTirion.map((c) => sessionIdFor({ issue: c.issue, role: c.role, nightId: c.nightId }));
  assert.deepEqual(sessions(firstTools), ['issue-929-reproducer-night-2026-12-20', 'issue-929-sceptic-night-2026-12-20']);
  assert.deepEqual(sessions(secondTools), ['issue-929-reproducer-night-2026-12-21', 'issue-929-sceptic-night-2026-12-21']);

  // Each night keeps its own log and chain.
  assert.ok(existsSync(path.join(env.root, 'runs', `${SECOND}.log`)));
  const store = new FileOmegaAuditLogStore(path.join(env.root, 'runs', 'audit', SECOND, AUDIT_FILE), Buffer.from(KEY, 'utf8'));
  assert.equal((await store.verifyChain()).ok, true);

  // A restart of the first night still finds its finished thread.
  const rerun = makeTools();
  const third = await night(env, { tools: rerun.tools, input: { issues: [929] } });
  assert.deepEqual(third.result.results, [{ issue: 929, action: 'skip', status: 'succeeded' }]);
  assert.equal(rerun.count('runTirion'), 0);
});

test('runNight: a config without a nightId is fine, the night adds its own', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const { nightId, ...config } = baseConfig(env.root);
  assert.ok(nightId);
  const { result } = await night(env, { tools: fake.tools, input: { issues: [929], config, nightId: 'trial-1' } });
  assert.equal(result.reason, 'done');
  assert.ok(fake.calls.runTirion.length > 0);
  assert.ok(fake.calls.runTirion.every((c) => c.nightId === 'trial-1'));
  assert.ok(existsSync(stateFileFor(env.root, 'trial-1')));
});

test('runNight: hours too short → exit 2, nothing opened or logged', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const { result, kills } = await night(env, { tools: fake.tools, input: { hours: 0.1 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.reason, 'hours_too_short');
  assert.equal(kills.length, 0);
  assert.equal(existsSync(path.join(env.root, 'runs')), false);
});

test('runNight: another live night holds the chain → exit 2 night_already_running', async (t) => {
  const env = await nightEnv(t);
  const chain = await openAuditChain({ dir: env.auditDir, key: KEY });
  try {
    const fake = makeTools();
    const { result } = await night(env, { tools: fake.tools });
    assert.equal(result.exitCode, 2);
    assert.equal(result.reason, 'night_already_running');
    assert.equal(fake.count('fetchIssue'), 0);
    assert.equal(existsSync(path.join(env.root, NIGHT_LOCK)), false, 'the night lock is released when the chain is refused');
    assert.equal(existsSync(auditChainPaths(env.auditDir).lock), true, 'the other night\'s chain lock is left alone');
  } finally {
    await chain.close();
  }
});

// ---------------------------------------------------------------------------
// runNight: the machine-wide night lock and the try/finally that releases both locks
// ---------------------------------------------------------------------------

const nightLockOf = (env) => path.join(env.root, NIGHT_LOCK);
const chainLockOf = (env) => auditChainPaths(env.auditDir).lock;

/** deps.takeLock that records its input and judges 'before boot' against epoch 0 (the fake clock is in the past). */
function recordingTakeLock() {
  const calls = [];
  const fn = (input) => {
    calls.push(input);
    return takeLock({ ...input, bootTime: 0 });
  };
  return { fn, calls };
}

async function assertLocksReleased(env) {
  assert.equal(existsSync(nightLockOf(env)), false, 'night.lock is gone');
  assert.equal(existsSync(chainLockOf(env)), false, 'the chain lock is gone');
  const again = await takeLock({ lock: nightLockOf(env) });
  await again.release();
  const chain = await openAuditChain({ dir: env.auditDir, key: KEY });
  await chain.close();
}

test('runNight takes <root>/runs/state/night.lock through deps.takeLock and releases it at the end', async (t) => {
  const env = await nightEnv(t);
  const lock = recordingTakeLock();
  const { result } = await night(env, { tools: makeTools().tools, input: { issues: [929] }, deps: { takeLock: lock.fn } });
  assert.equal(result.reason, 'done');
  assert.equal(lock.calls.length, 1);
  assert.equal(lock.calls[0].lock, nightLockOf(env));
  assert.equal(typeof lock.calls[0].now, 'function');
  assert.equal(lock.calls[0].now(), NOW, 'the night\'s clock is passed');
  await assertLocksReleased(env);
});

test('runNight: a second live night with a different nightId → exit 2 night_already_running, nothing logged', async (t) => {
  const env = await nightEnv(t);
  await mkdir(path.join(env.root, STATE_DIR), { recursive: true });
  const held = await takeLock({ lock: nightLockOf(env) }); // this live process, after boot: another night is running
  try {
    const body = await readFile(nightLockOf(env), 'utf8');
    const fake = makeTools();
    const { result } = await night(env, { tools: fake.tools, input: { nightId: 'night-other-1' } });
    assert.equal(result.exitCode, 2);
    assert.equal(result.reason, 'night_already_running');
    assert.equal(fake.count('fetchIssue'), 0);
    assert.equal(fake.count('runTirion'), 0);
    assert.equal(existsSync(path.join(env.root, 'runs', 'night-other-1.log')), false, 'nothing logged');
    assert.equal(existsSync(path.join(env.root, 'runs', 'audit', 'night-other-1', AUDIT_FILE)), false, 'no chain written');
    assert.equal(await readFile(nightLockOf(env), 'utf8'), body, 'the running night\'s lock is left alone');
  } finally {
    await held.release();
  }
});

test('runNight: a stale night lock (dead holder) is taken over and the night runs', async (t) => {
  const env = await nightEnv(t);
  await mkdir(path.join(env.root, STATE_DIR), { recursive: true });
  await writeFile(nightLockOf(env), `${JSON.stringify({ pid: 999999, startedAt: '2026-12-19T00:00:00.000Z' })}\n`);
  const lock = recordingTakeLock();
  const deadTake = (input) => { lock.calls.push(input); return takeLock({ ...input, bootTime: 0, isProcessAlive: (pid) => pid !== 999999 }); };
  const { result } = await night(env, { tools: makeTools().tools, input: { issues: [929] }, deps: { takeLock: deadTake } });
  assert.equal(result.reason, 'done');
  await assertLocksReleased(env);
});

test('runNight: a throw from deps.readText (EACCES) passes through and releases both locks', async (t) => {
  const env = await nightEnv(t);
  const lock = recordingTakeLock();
  const denied = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
  await assert.rejects(
    night(env, { tools: makeTools().tools, deps: { takeLock: lock.fn, readText: async () => { throw denied; } } }),
    (error) => error === denied,
  );
  assert.equal(lock.calls.length, 1, 'the night lock was taken');
  await assertLocksReleased(env);
});

test('runNight: a throw from openStore passes through and releases both locks', async (t) => {
  const env = await nightEnv(t);
  const lock = recordingTakeLock();
  await assert.rejects(
    night(env, { tools: makeTools().tools, deps: { takeLock: lock.fn, openStore: async () => { throw new Error('store cannot open'); } } }),
    /store cannot open/,
  );
  await assertLocksReleased(env);
});

test('runNight: a throw from store.close is ignored, and both locks are still released', async (t) => {
  const env = await nightEnv(t);
  const lock = recordingTakeLock();
  let closed = 0;
  const openStore = async (file) => {
    await mkdir(path.dirname(file), { recursive: true });
    const store = await SqliteWorkflowRunStore.open(file);
    const wrapped = Object.create(store);
    wrapped.close = async () => {
      closed += 1;
      await store.close();
      throw new Error('close broke');
    };
    return wrapped;
  };
  const { result } = await night(env, { tools: makeTools().tools, input: { issues: [929] }, deps: { takeLock: lock.fn, openStore } });
  assert.equal(result.reason, 'done');
  assert.equal(result.exitCode, 0);
  assert.equal(closed, 1, 'the store is closed once');
  await assertLocksReleased(env);
});

test('runNight: a throw mid-night (an engine that cannot be built) releases both locks', async (t) => {
  const env = await nightEnv(t);
  const lock = recordingTakeLock();
  await assert.rejects(
    night(env, { tools: makeTools().tools, deps: { takeLock: lock.fn, createOmega: () => { throw new Error('no engine'); } } }),
    /no engine/,
  );
  await assertLocksReleased(env);
});

// ---------------------------------------------------------------------------
// runNight: log failure (a chain.append that fails after its line reached the log)
// ---------------------------------------------------------------------------

/** deps.openAuditChain: the real chain, whose k-th append (1-based) fails without writing. */
function chainFailingAt(k, message = 'chain disk full') {
  const state = { appends: 0, error: new Error(message) };
  const open = async (input) => {
    const chain = await openAuditChain(input);
    return {
      file: chain.file,
      length: chain.length,
      append: async (entry) => {
        state.appends += 1;
        if (state.appends === k) throw state.error;
        return chain.append(entry);
      },
      close: () => chain.close(),
    };
  };
  return { open, state };
}

for (const k of [1, 3, 5]) {
  test(`runNight: a chain.append failing on log line ${k} → exit 1 log_failed, nothing written after that line`, async (t) => {
    const env = await nightEnv(t);
    const failing = chainFailingAt(k);
    const lock = recordingTakeLock();
    const { result, prints } = await night(env, { tools: makeTools().tools, deps: { openAuditChain: failing.open, takeLock: lock.fn } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.reason, 'log_failed');
    const lines = await logLines(env);
    assert.equal(lines.length, k, `the log stops at the failed line: ${lines.join('\n')}`);
    const steps = lines.map(stepOf);
    assert.ok(!steps.includes('night_stop'), 'no night_stop');
    if (k < 5) assert.ok(!steps.includes('issue_end'), 'no issue_end');
    assert.equal(failing.state.appends, k, 'nothing more reaches the chain');
    const ledgerFile = path.join(env.auditDir, AUDIT_FILE);
    assert.equal(existsSync(ledgerFile) ? (await chainEntries(env)).length : 0, k - 1);
    assert.ok(
      prints.includes(`night ${NIGHT} stopped (log_failed): the audit chain could not record a log line: chain disk full`),
      JSON.stringify(prints),
    );
    await assertLocksReleased(env);
    // The log is one line ahead of the chain: the case a restart repairs.
    await night(env, { tools: makeTools().tools });
    const { result: verified, printed } = await verifyNightLog(env);
    assert.equal(verified.exitCode, 0, printed.join('\n'));
    assert.ok((await logLines(env)).some((l) => stepOf(l) === 'log_recovered'));
  });
}

/** deps.openAuditChain: the real chain, whose append of the first entry that mentions `needle` fails without writing. */
function chainFailingOn(needle, message = 'chain disk full') {
  const state = { failed: 0, error: new Error(message) };
  const open = async (input) => {
    const chain = await openAuditChain(input);
    return {
      file: chain.file,
      length: chain.length,
      append: async (entry) => {
        if (state.failed === 0 && JSON.stringify(entry).includes(needle)) {
          state.failed += 1;
          throw state.error;
        }
        return chain.append(entry);
      },
      close: () => chain.close(),
    };
  };
  return { open, state };
}

test('runNight: after a log_failed stop right after check_test, a restart reuses the saved proof (trial-2026-12-20c)', async (t) => {
  const env = await nightEnv(t);
  const failing = chainFailingOn('open_pr');
  const first = makeTools();
  const { result: stopped } = await night(env, { tools: first.tools, input: { issues: [929] }, deps: { openAuditChain: failing.open } });
  assert.equal(failing.state.failed, 1, 'the chain failed on the open_pr line');
  assert.equal(stopped.exitCode, 1);
  assert.equal(stopped.reason, 'log_failed');
  assert.equal(first.count('runTirion:reproducer'), 1, 'the first night wrote the proof with Tirion');
  const before = await logLines(env);
  assert.ok(before.some((l) => stepOf(l) === 'reproducer' && resultOf(l).startsWith('written attempt 1')), before.join('\n'));
  assert.ok(before.some((l) => stepOf(l) === 'check_test'), 'check_test was logged');
  assert.ok(!before.some((l) => stepOf(l) === 'issue_end'), 'the issue had not finished');

  // The night starts over from the Scout; the resumed Reproducer session answers ok without writing the file.
  const second = makeTools({ reproducer: [{ kind: 'missing' }, { kind: 'missing' }] });
  const { result } = await night(env, { tools: second.tools, input: { issues: [929] } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.results.map((r) => [r.issue, r.status]), [[929, 'succeeded']]);
  assert.equal(second.count('runTirion:reproducer'), 0, 'the saved proof is reused: Tirion is not asked again');
  assert.equal(second.count('prepareWorktree'), 0);
  const after = (await logLines(env)).slice(before.length);
  assert.ok(
    after.some((l) => l.includes('#929') && stepOf(l) === 'reproducer' && resultOf(l).startsWith('written attempt 1')),
    after.join('\n'),
  );
  assert.ok(!after.some((l) => l.includes('proof_missing')), after.join('\n'));
  assert.ok(after.some((l) => l.includes('#929') && stepOf(l) === 'issue_end'), 'the issue finished');
  const ledger = await readRecord({ dir: path.join(env.root, 'runs', 'ledger', NIGHT), issue: 929 });
  assert.equal(ledger.verdict, 'still_broken');
});

test('runNight: a budget already spent before a restart stops before any issue', async (t) => {
  const env = await nightEnv(t);
  await mkdir(path.dirname(env.logFile), { recursive: true });
  await writeFile(env.logFile, '2026-12-20T00:00:00Z  #1  reproducer  written attempt 1  $5.0000\n');
  const fake = makeTools();
  const { result, prints } = await night(env, { tools: fake.tools });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'budget');
  assert.deepEqual(result.counts, { done: 0, skipped: 0, failed: 0, paused: 0, notStarted: 2 });
  assert.ok(near(result.costUsd, 5));
  assert.equal(fake.count('runTirion'), 0);
  const summary = `night ${NIGHT} stopped (budget): 0 done, 0 skipped, 0 failed, 0 paused, 2 not started; Tirion $5.0000 of $5.0000`;
  assert.ok(prints.includes(summary), JSON.stringify(prints));
  const lines = await logLines(env);
  assert.ok(lines.at(-1).includes('stopped (budget)'), lines.at(-1));
});

// ---------- runNight: the request budget and budget_stop ----------

const TAGGED_LINE = (n) => `2026-12-20T00:00:00Z  #1  reproducer  written attempt 1 [requests ${n}] [attempt 1]  $0.0000\n`;

test('runNight: requests already logged before a restart reach maxRequests: stops before any issue and logs budget_stop', async (t) => {
  const env = await nightEnv(t);
  await mkdir(path.dirname(env.logFile), { recursive: true });
  await writeFile(env.logFile, TAGGED_LINE(250) + TAGGED_LINE(150));
  const fake = makeTools();
  const { result, prints } = await night(env, { tools: fake.tools, input: { maxRequests: 400 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'budget');
  assert.deepEqual(result.counts, { done: 0, skipped: 0, failed: 0, paused: 0, notStarted: 2 });
  assert.equal(fake.count('runTirion'), 0);
  assert.equal(fake.count('fetchIssue'), 0);
  assert.ok(prints.some((p) => p.includes('stopped (budget)')), JSON.stringify(prints));
  const lines = await logLines(env);
  const stop = lines.find((l) => stepOf(l) === 'budget_stop');
  assert.ok(stop, lines.join('\n'));
  assert.equal(stop.split('  ')[1], '-', 'issue null');
  assert.equal(resultOf(stop), 'requests 400 reached the limit 400');
  assert.ok(stop.endsWith('$0.0000'), stop);
  assert.ok(lines.findIndex((l) => stepOf(l) === 'night_start') < lines.indexOf(stop));
  assert.ok(lines.indexOf(stop) < lines.findIndex((l) => stepOf(l) === 'night_stop'));
  assert.ok(lines.at(-1).includes('stopped (budget)'));
});

test('runNight: requests below maxRequests (or no limit) do not stop the night', async (t) => {
  const env = await nightEnv(t);
  await mkdir(path.dirname(env.logFile), { recursive: true });
  await writeFile(env.logFile, TAGGED_LINE(399));
  const below = await night(env, { tools: makeTools().tools, input: { issues: [929], maxRequests: 400000 } });
  assert.equal(below.result.reason, 'done');
  assert.ok(!(await logLines(env)).some((l) => stepOf(l) === 'budget_stop'));

  const env2 = await nightEnv(t);
  await mkdir(path.dirname(env2.logFile), { recursive: true });
  await writeFile(env2.logFile, TAGGED_LINE(100000));
  for (const maxRequests of [undefined, null]) {
    const env3 = await nightEnv(t);
    await mkdir(path.dirname(env3.logFile), { recursive: true });
    await writeFile(env3.logFile, TAGGED_LINE(100000));
    const out = await night(env3, { tools: makeTools().tools, input: { issues: [929], maxRequests } });
    assert.equal(out.result.reason, 'done', String(maxRequests));
    assert.deepEqual(out.result.results, [{ issue: 929, action: 'start', status: 'succeeded' }]);
  }
});

test('runNight: the requests Tirion reports during the night drain the issue; budget_stop is logged before issue_end', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const { result } = await night(env, { tools: fake.tools, input: { maxRequests: 3 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'budget');
  assert.equal(result.counts.paused, 1);
  assert.equal(result.counts.notStarted, 1);
  assert.deepEqual(result.results, [{ issue: 929, action: 'start', status: 'waiting' }]);
  assert.ok(fake.calls.fetchIssue.every((c) => c.number === 929));
  const lines = await logLines(env);
  const steps = lines.map(stepOf);
  const stop = steps.indexOf('budget_stop');
  assert.ok(stop >= 0, lines.join('\n'));
  assert.ok(stop < steps.indexOf('issue_end'), `budget_stop comes before issue_end:\n${lines.join('\n')}`);
  assert.equal(resultOf(lines[stop]), 'requests 3 reached the limit 3');
  assert.ok(lines.at(-1).includes('stopped (budget)'));
  assert.ok(lines.some((l) => stepOf(l) === 'reproducer' && l.includes('[requests 3]')), 'the Reproducer line carries its request count');
});

test('runNight: a night that stopped on requests resumes the paused issue in the next night run with a higher limit', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { maxRequests: 3 } });
  // The earlier '[requests n]' tags count after a restart: a limit just above them is reached by the next Tirion step.
  const next = makeTools();
  const second = await night(env, { tools: next.tools, input: { maxRequests: 4 } });
  assert.equal(second.result.results[0].issue, 929);
  assert.equal(second.result.results[0].action, 'resume', 'the paused issue is resumed, not restarted');
  assert.equal(second.result.reason, 'budget', 'the earlier requests still count: 3 + this run');

  // With a large limit, a third run (same night) has nothing left to stop it.
  const env2 = await nightEnv(t);
  await night(env2, { tools: makeTools().tools, input: { maxRequests: 3 } });
  const finished = await night(env2, { tools: makeTools().tools, input: { maxRequests: 400000 } });
  assert.equal(finished.result.reason, 'done');
  assert.equal(finished.result.results[0].issue, 929);
  assert.equal(finished.result.results[0].action, 'resume');
  assert.equal(finished.result.results[0].status, 'succeeded');
});

// ---------- runNight: the audit chain head reaches open_pr ----------

test('runNight: every step gets chainHead; open_pr writes the latest chain entry into the PR description', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const { result } = await night(env, { tools: fake.tools, input: { config: baseConfig(env.root, GATE_CONFIG) } });
  assert.equal(result.reason, 'done');
  assert.equal(fake.count('openPr'), 2);
  const entries = await chainEntries(env);
  const heads = fake.calls.openPr.map((call) => {
    const match = /Audit chain: entry (\d+), hash `([0-9a-f]{64})`\./.exec(call.body);
    assert.ok(match, call.body);
    return { index: Number(match[1]), hash: match[2] };
  });
  for (const head of heads) {
    assert.equal(entries[head.index].hash, head.hash, 'the described entry is a real chain entry');
    assert.ok(head.index >= 1, 'lines were already written (night_start, the Scout...)');
  }
  assert.ok(heads[1].index > heads[0].index, 'the second issue sees a later head');
  assert.ok(heads[0].index < entries.length - 1);
});

test('runNight: with the gate on, deps.sleep reaches the gate and merge polls', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools({ fixedIn: '1.10.5' });
  const sleep = async () => {};
  const { result } = await night(env, {
    tools: fake.tools, input: { issues: [929], config: baseConfig(env.root, GATE_CONFIG) }, deps: { sleep },
  });
  assert.equal(result.reason, 'done');
  assert.equal(fake.calls.sonarGate[0].sleep, sleep);
  assert.equal(fake.calls.mergeRegressionPr[0].sleep, sleep);
  const gate = (await logLines(env)).find((l) => stepOf(l) === 'sonar_gate');
  assert.ok(gate && resultOf(gate).startsWith('passed'), gate);
  const publish = (await logLines(env)).find((l) => stepOf(l) === 'publish');
  assert.ok(publish && resultOf(publish).startsWith('merged #14'), publish);
});

test('runNight: the budget running out mid-issue drains it (paused) and stops the night', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools({ sceptic: [{ veto: false, reason: 'Faithful.', cost: 0.2 }] });
  const { result } = await night(env, { tools: fake.tools, input: { nightBudgetUsd: 0.3 } });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'budget');
  assert.equal(result.counts.paused, 1);
  assert.equal(result.counts.notStarted, 1);
  assert.deepEqual(result.results.map((r) => r.issue), [929]);
  assert.ok(fake.calls.fetchIssue.every((c) => c.number === 929));
  assert.ok(result.costUsd >= 0.3);
  assert.ok((await logLines(env)).at(-1).includes('stopped (budget)'));
});

test('runNight: the deadline between issues stops cleanly and logs why', async (t) => {
  const env = await nightEnv(t);
  const clock = { now: NOW };
  const fake = makeTools({ writeRecordThrow: () => { clock.now = NOW + 3 * 3600 * 1000; return null; } });
  const { result } = await night(env, { tools: fake.tools, clock });
  assert.equal(result.exitCode, 0);
  assert.equal(result.reason, 'deadline');
  assert.equal(result.counts.done, 1);
  assert.equal(result.counts.notStarted, 1);
  assert.ok(fake.calls.fetchIssue.every((c) => c.number === 929));
  assert.ok((await logLines(env)).at(-1).includes('stopped (deadline)'));
});

test('runNight: a drained run is paused; the next night resumes it without rerunning finished steps', async (t) => {
  const env = await nightEnv(t);
  const controller = new AbortController();
  const asked = [];
  const fake = makeTools({ reproducer: [{ kind: 'good', before: () => controller.abort() }] });
  const { result } = await night(env, {
    tools: fake.tools,
    deps: { timeoutSignal: (ms) => { asked.push(ms); return controller.signal; } },
  });
  assert.equal(result.reason, 'deadline');
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.results, [{ issue: 929, action: 'start', status: 'waiting' }]);
  assert.equal(result.counts.paused, 1);
  assert.equal(result.counts.notStarted, 1);
  assert.equal(asked[0], 2 * 3600 * 1000 - 1985000, 'drain timer = drainAt - now');

  const next = makeTools();
  const second = await night(env, { tools: next.tools });
  assert.equal(second.result.reason, 'done');
  assert.deepEqual(second.result.results, [
    { issue: 929, action: 'resume', status: 'succeeded' },
    { issue: 933, action: 'start', status: 'succeeded' },
  ]);
  assert.ok(next.calls.fetchIssue.every((c) => c.number === 933), 'the Scout of 929 is not rerun');
  assert.equal(next.calls['runTirion:reproducer'].filter((c) => c.issue === 929).length, 0, 'the Reproducer of 929 is not rerun');
});

test('runNight: a failed issue gives exit 1, the night goes on, and the next night skips it', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools({ sceptic: [{ veto: true, reason: 'Made up.' }] });
  fake.tools.decideVerdict = (input) => {
    if (input.vetoed === true) throw new TypeError('judge wiring broke');
    return REAL_STEP_TOOLS.decideVerdict(input);
  };
  const { result, prints } = await night(env, { tools: fake.tools });
  assert.equal(result.exitCode, 1);
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.results, [
    { issue: 929, action: 'start', status: 'failed' },
    { issue: 933, action: 'start', status: 'succeeded' },
  ]);
  assert.deepEqual(result.counts, { done: 1, skipped: 0, failed: 1, paused: 0, notStarted: 0 });
  assert.ok(prints.some((p) => p.includes('1 done, 0 skipped, 1 failed')));

  const again = makeTools();
  const second = await night(env, { tools: again.tools });
  assert.deepEqual(second.result.results.map((r) => r.action), ['skip', 'skip']);
  assert.equal(again.count('fetchIssue'), 0);
});

test('runNight: a throw from runWorkflow is logged as issue_error and counts as failed', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const wrapped = (options) => {
    const app = createOmega(options);
    const original = app.runWorkflow.bind(app);
    app.runWorkflow = async (workflow, input, opts) => {
      if (input.issue === 929) throw new Error('engine down');
      return original(workflow, input, opts);
    };
    return app;
  };
  const { result } = await night(env, { tools: fake.tools, deps: { createOmega: wrapped } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.counts.failed, 1);
  assert.equal(result.counts.done, 1);
  const lines = await logLines(env);
  const error = lines.find((l) => stepOf(l) === 'issue_error');
  assert.ok(error && error.includes('#929') && error.includes('engine down'), error);
});

test('runNight: a step timeout cleans leftovers before the retry and again after the run', async (t) => {
  const env = await nightEnv(t);
  let fail = 1;
  const fake = makeTools({
    writeRecordThrow: () => (fail-- > 0 ? new Error('Workflow node clerk timed out after 60000 ms.') : null),
  });
  const { result, kills } = await night(env, { tools: fake.tools, input: { issues: [929] } });
  assert.equal(result.reason, 'done');
  assert.deepEqual(result.results, [{ issue: 929, action: 'start', status: 'succeeded' }]);
  assert.equal(kills.length, 3, 'start, on the timeout, after the run');
  const lines = await logLines(env);
  assert.ok(lines.some((l) => stepOf(l) === 'clerk' && l.includes('retrying:') && l.includes('timed out after')));
});

test('runNight: a leftover cleanup error is logged and the night goes on', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const { result } = await night(env, {
    tools: fake.tools,
    input: { issues: [929] },
    deps: { killLeftovers: async () => { throw new Error('process listing failed'); } },
  });
  assert.equal(result.reason, 'done');
  assert.equal(result.exitCode, 0);
  // Ambiguity (reported): 'leftovers error: <message>' is read as step 'leftovers', result 'error: <message>'.
  const lines = await logLines(env);
  assert.ok(lines.some((l) => stepOf(l) === 'leftovers' && l.split('  ')[3] === 'error: process listing failed'), lines.join('\n'));
});

test('runNight: leftovers found on start reset their worktrees under the config workRoot', async (t) => {
  const env = await nightEnv(t);
  const fake = makeTools();
  const resets = [];
  await night(env, {
    tools: fake.tools,
    input: { issues: [929] },
    deps: {
      killLeftovers: async () => ({ found: [{ pid: 4242, commandLine: 'tirion.exe --session-id issue-933-sceptic' }], killed: [4242], failed: [] }),
      resetWorktree: async (i) => { resets.push(i.dir); return { outcome: 'clean', dir: i.dir }; },
    },
  });
  assert.ok(resets.includes(path.join(baseConfig(env.root).workRoot, 'issue-933')), JSON.stringify(resets));
});

// ---------------------------------------------------------------------------
// runNight step 4b: squaring the log with the chain when a night (re)opens them
// ---------------------------------------------------------------------------

const RECOVERED = 'recovered 1 log line written before the crash';
const resultOf = (line) => line.split('  ')[3];

/** verifyLog of the night's chain and log, with Omega's own store (read-only). */
async function verifyNightLog(env) {
  const printed = [];
  const result = await verifyLog({ dir: env.auditDir, key: KEY, logFile: env.logFile, print: (l) => printed.push(l) });
  return { result, printed };
}

/** A kill between appendLog and chain.append: the line reaches the log, never the chain. */
function appendUnchained(env, { issue = 929, step = 'judge', result = 'still_broken fails_today [attempt 1]', at = NOW } = {}) {
  return appendLog({ runsDir: path.join(env.root, 'runs'), nightId: NIGHT, issue, step, result, now: () => at });
}

async function chainEntries(env) {
  return JSON.parse(await readFile(path.join(env.auditDir, AUDIT_FILE), 'utf8')).entries;
}

test('runNight 4b: one unchained last line is added to the chain and logged as log_recovered before night_start', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const firstCount = (await logLines(env)).length;
  const { line: lost } = await appendUnchained(env, { issue: 929, step: 'judge' });
  assert.equal((await verifyNightLog(env)).result.exitCode, 1, 'before the restart the log has a line the chain lacks');

  const { result } = await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  assert.equal(result.reason, 'done');
  assert.equal(result.exitCode, 0);

  const { result: verified, printed } = await verifyNightLog(env);
  assert.equal(verified.exitCode, 0, printed.join('\n'));
  assert.equal(verified.ok, true);
  assert.equal(verified.log.ok, true);

  const lines = await logLines(env);
  assert.equal(lines[firstCount], lost, 'the unchained line stays where it was written');
  const recovered = lines.findIndex((l) => stepOf(l) === 'log_recovered');
  const restart = lines.findIndex((l, i) => i > firstCount && stepOf(l) === 'night_start');
  assert.equal(recovered, firstCount + 1, 'log_recovered is the first line the restarted night writes');
  assert.ok(restart > recovered, 'log_recovered comes before the second night_start');
  assert.equal(lines.filter((l) => stepOf(l) === 'log_recovered').length, 1);
  assert.equal(lines.filter((l) => stepOf(l) === 'log_check').length, 0);
  const line = lines[recovered];
  assert.equal(line.split('  ')[1], '-', 'issue null');
  assert.equal(resultOf(line), RECOVERED);
  assert.ok(line.endsWith('$0.0000'), line);

  const entries = await chainEntries(env);
  assert.deepEqual(entries.map((e) => e.authorization.fingerprint), lines.map(sha256));
  const added = entries[firstCount].authorization;
  assert.equal(added.fingerprint, sha256(lost));
  assert.equal(added.action, 'judge', 'the recovered entry carries the line\'s own step');
  assert.equal(added.resource, 'issue');
  assert.equal(added.resourceId, '929');
  const store = new FileOmegaAuditLogStore(path.join(env.auditDir, AUDIT_FILE), Buffer.from(KEY, 'utf8'));
  assert.deepEqual(await store.verifyChain(), { ok: true, length: lines.length });
});

test('runNight 4b: a night-level unchained line (issue -) recovers with resource night', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const firstCount = (await logLines(env)).length;
  const { line: lost } = await appendUnchained(env, { issue: null, step: 'issue_start', result: 'start' });
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  assert.equal((await verifyNightLog(env)).result.exitCode, 0);
  const added = (await chainEntries(env))[firstCount].authorization;
  assert.equal(added.fingerprint, sha256(lost));
  assert.equal(added.action, 'issue_start');
  assert.equal(added.resource, 'night');
  assert.ok(!('resourceId' in added));
});

test('runNight 4b: a log line with no chain yet (no audit.json) is recovered', async (t) => {
  const env = await nightEnv(t);
  const { line: lost } = await appendUnchained(env, { issue: 933, step: 'reproducer', result: 'written attempt 1' });
  assert.equal(existsSync(path.join(env.auditDir, AUDIT_FILE)), false);
  const { result } = await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  assert.equal(result.reason, 'done');
  const lines = await logLines(env);
  assert.equal(lines[0], lost);
  assert.equal(stepOf(lines[1]), 'log_recovered');
  assert.equal(resultOf(lines[1]), RECOVERED);
  assert.equal(stepOf(lines[2]), 'night_start');
  assert.equal((await verifyNightLog(env)).result.exitCode, 0);
  assert.equal((await chainEntries(env))[0].authorization.fingerprint, sha256(lost));
});

test('runNight 4b: two unchained lines change nothing; the night logs log_check and verifyLog stays exit 1', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const entriesBefore = (await chainEntries(env)).length;
  await appendUnchained(env, { issue: 929, step: 'judge' });
  await appendUnchained(env, { issue: 929, step: 'clerk', result: 'recorded' });
  const linesBefore = (await logLines(env)).length;
  assert.equal(linesBefore, entriesBefore + 2);

  const { result } = await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  assert.equal(result.reason, 'done');

  const lines = await logLines(env);
  const check = lines.findIndex((l) => stepOf(l) === 'log_check');
  assert.equal(check, linesBefore, 'log_check is the first line the restarted night writes');
  assert.equal(resultOf(lines[check]), `log and chain differ: ${linesBefore} lines, ${entriesBefore} entries`);
  assert.equal(lines[check].split('  ')[1], '-', 'issue null');
  const restart = lines.findIndex((l, i) => i > check && stepOf(l) === 'night_start');
  assert.ok(restart > check, 'log_check comes before the second night_start');
  assert.equal(lines.filter((l) => stepOf(l) === 'log_recovered').length, 0);

  const entries = await chainEntries(env);
  assert.ok(!entries.some((e) => e.authorization.fingerprint === sha256(lines[entriesBefore])), 'the unchained lines are not added');
  assert.ok(!entries.some((e) => e.authorization.fingerprint === sha256(lines[entriesBefore + 1])));
  const { result: verified } = await verifyNightLog(env);
  assert.equal(verified.exitCode, 1);
  assert.equal(verified.ok, false);
  assert.equal(verified.firstBreak, null, 'the chain itself is still valid');
  assert.equal(verified.log.ok, false);
});

test('runNight 4b: one extra last line that does not parse is not recovered (log_check)', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const entriesBefore = (await chainEntries(env)).length;
  await writeFile(env.logFile, `${await readFile(env.logFile, 'utf8')}hand-written text\n`);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const lines = await logLines(env);
  assert.ok(lines.some((l) => stepOf(l) === 'log_check' && resultOf(l) === `log and chain differ: ${entriesBefore + 1} lines, ${entriesBefore} entries`), lines.join('\n'));
  assert.equal(lines.filter((l) => stepOf(l) === 'log_recovered').length, 0);
  assert.equal((await verifyNightLog(env)).result.exitCode, 1);
});

test('runNight 4b: an edited earlier line plus one extra line is not recovered (log_check)', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const before = await logLines(env);
  before[0] = `${before[0]}x`;
  await writeFile(env.logFile, `${before.join('\n')}\n`);
  await appendUnchained(env);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const lines = await logLines(env);
  assert.ok(lines.some((l) => stepOf(l) === 'log_check' && resultOf(l) === `log and chain differ: ${before.length + 1} lines, ${before.length} entries`), lines.join('\n'));
  assert.equal(lines.filter((l) => stepOf(l) === 'log_recovered').length, 0);
});

test('runNight 4b: lines missing from the log → log_check, nothing added', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const before = await logLines(env);
  await writeFile(env.logFile, `${before.slice(0, -2).join('\n')}\n`);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const lines = await logLines(env);
  assert.ok(lines.some((l) => stepOf(l) === 'log_check' && resultOf(l) === `log and chain differ: ${before.length - 2} lines, ${before.length} entries`), lines.join('\n'));
  assert.equal(lines.filter((l) => stepOf(l) === 'log_recovered').length, 0);
});

test('runNight 4b: an untouched restart logs neither log_recovered nor log_check', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const steps = (await logLines(env)).map(stepOf);
  assert.equal(steps.filter((s) => s === 'log_recovered').length, 0);
  assert.equal(steps.filter((s) => s === 'log_check').length, 0);
  assert.equal(steps.filter((s) => s === 'night_start').length, 2);
  assert.equal((await verifyNightLog(env)).result.exitCode, 0);
});

test('runNight 4b: a fresh night (no log, no chain) logs neither, and night_start is its first line', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const steps = (await logLines(env)).map(stepOf);
  assert.equal(steps[0], 'night_start');
  assert.ok(!steps.includes('log_recovered') && !steps.includes('log_check'));
});

test('runNight 4b: a CRLF copy of an untouched log is a match on restart (no log_check)', async (t) => {
  const env = await nightEnv(t);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const before = await logLines(env);
  await writeFile(env.logFile, `${before.join('\r\n')}\r\n`);
  await night(env, { tools: makeTools().tools, input: { issues: [929] } });
  const text = await readFile(env.logFile, 'utf8');
  assert.ok(!text.includes('log_check'), text);
  assert.ok(!text.includes('log_recovered'), text);
  assert.equal((await verifyNightLog(env)).result.exitCode, 0);
});

for (const [name, input] of [
  ['no issues', { issues: [] }],
  ['repeated issues', { issues: [929, 929] }],
  ['a bad issue', { issues: [0] }],
  ['maxRequests 0', { maxRequests: 0 }],
  ['maxRequests 1.5', { maxRequests: 1.5 }],
  ['maxRequests negative', { maxRequests: -3 }],
  ['maxRequests a string', { maxRequests: '400' }],
  ['hours 0', { hours: 0 }],
  ['hours 25', { hours: 25 }],
  ['budget 0', { nightBudgetUsd: 0 }],
  ['a bad night id', { nightId: 'a/b' }],
  ['a night id longer than 64', { nightId: 'n'.repeat(65) }],
  ['no night id', { nightId: undefined }],
]) {
  test(`runNight: ${name} is a TypeError`, async (t) => {
    const env = await nightEnv(t);
    await assert.rejects(night(env, { tools: makeTools().tools, input }), TypeError);
  });
}

test('runNight: a bad config is a TypeError', async (t) => {
  const env = await nightEnv(t);
  const config = baseConfig(env.root, { scepticModel: 'claude-opus-5-5' });
  await assert.rejects(night(env, { tools: makeTools().tools, input: { config } }), TypeError);
});
