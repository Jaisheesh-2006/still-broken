// Shared fakes for the workflow tests. Written from the contracts in the workflow JSDoc and the tool modules' JSDoc only.
// Nothing here spawns a process or touches the network: every tool a step uses is either a fake below or a pure real
// tool (wrapped so its calls are counted).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compareVersions } from '../../../src/tools/versions.js';
import { REAL_STEP_TOOLS } from '../../../src/workflow/steps.js';

export const REPORTED = '1.8.28';
export const LATEST = '1.11.13';
export const VERSIONS = ['1.8.27', REPORTED, '1.9.0', '1.10.0', '1.10.4', '1.10.5', '1.11.0', LATEST];
export const NOW = Date.UTC(2026, 11, 20, 1, 2, 3);
/** The head commit of the fake test PR, and the tokens a gate-on config needs. */
export const HEAD_SHA = 'a'.repeat(40);
export const GATE_CONFIG = Object.freeze({ gate: true, token: 'gh-token', sonarToken: 'sonar-token' });
/** The night every step config in these tests belongs to (checkStepConfig requires one). */
export const NIGHT_ID = 'night-2026-12-20';

/** An expected value the issue text holds, and one it does not (a made-up value: a weak test). */
export const GOOD_EXPECTED = '2018-04-01T00:01:00Z';
export const WEAK_EXPECTED = '1999-12-31T23:59:59Z';

export function bugIssue(number = 929) {
  return {
    number,
    title: 'customParseFormat strict mode bug',
    body: [
      `dayjs ${REPORTED}`,
      '```js',
      'dayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true).toISOString()',
      '```',
      `expected ${GOOD_EXPECTED} but it returns Invalid Date`,
    ].join('\n'),
    createdAt: '2020-06-11T00:00:00Z',
    labels: [],
    state: 'open',
    url: `https://github.com/iamkun/dayjs/issues/${number}`,
  };
}

export function featureIssue(number = 1) {
  return {
    number,
    title: 'Feature request: add quarters',
    body: '```js\ndayjs().quarter()\n```\nit should exist',
    createdAt: '2020-06-11T00:00:00Z',
    labels: ['enhancement'],
    state: 'open',
    url: `https://github.com/iamkun/dayjs/issues/${number}`,
  };
}

export function npmData() {
  const time = {};
  VERSIONS.forEach((v, i) => { time[v] = new Date(Date.UTC(2020, i, 1)).toISOString(); });
  return { outcome: 'cache', fetchedAt: '2026-12-19T00:00:00.000Z', latest: LATEST, versions: [...VERSIONS], time };
}

/** A proof that passes checkProofSource; `kind` is kept in a comment so the fake runRepro can read it back. */
export function proofSource(kind = 'good') {
  if (kind === 'unsafe') {
    return "// kind: unsafe\nconst fs = require('fs');\nconst test = require('node:test');\ntest('x', () => { fs.readFileSync('x'); });\n";
  }
  const asserts = expectedOf(kind).map((expected) => `assert.equal(dayjs('2018-04-01').toISOString(), '${expected}');`);
  return [
    `// kind: ${kind}`,
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const dayjs = require('dayjs');",
    `test('strict parse', () => { ${asserts.join(' ')} });`,
    '',
  ].join('\n');
}

/** The values a proof of this kind asserts: 'mixed' has one the issue writes and one it does not. */
function expectedOf(kind) {
  if (kind === 'mixed') return [GOOD_EXPECTED, WEAK_EXPECTED];
  return [kind === 'weak' ? WEAK_EXPECTED : GOOD_EXPECTED];
}

function kindOf(source) {
  const match = /^\/\/ kind: (\S+)/.exec(source);
  return match ? match[1] : 'good';
}

export function makeRun(version, outcome, expected = GOOD_EXPECTED, tz = 'UTC', message = 'x') {
  const reasons = { passed: 'all_passed', failed_assertion: 'assertion_failed', crashed: 'load_error' };
  return {
    outcome,
    reason: reasons[outcome],
    version,
    tz,
    tzOffsetMinutes: 0,
    tests: outcome === 'passed' ? { passed: 1, failed: 0, skipped: 0 } : { passed: 0, failed: 1, skipped: 0 },
    failures: outcome === 'passed' ? [] : [{ name: 'strict parse', kind: outcome === 'crashed' ? 'error' : 'assertion', message }],
    assertions: [{ method: 'equal', expected }],
    durationMs: 5,
    stderrTail: '',
  };
}

/**
 * Builds the fake tools. `scenario` (mutable, read at call time):
 *   issues: { [n]: issue | null | 'throw' }  (missing → bugIssue(n))
 *   reproducer: queue of { kind: 'good'|'weak'|'mixed'|'unsafe'|'crash'|'timeout'|'failed'|'missing', cost?, before?() }
 *   crashMessage: the error message of every crashed runRepro run (default 'x')
 *   sceptic: queue of { veto, reason, mistakenReport? (default false), cost?, requests?, before?() } or { outcome, output?, reason?, cost?, requests?, before?() }
 *     (one entry per Tirion call, so a Sceptic that fails for good needs two)
 *   recallLesson(input): the lesson an earlier night saved, or a throw (missing: the real one, which finds no file)
 *   checkFormatPlugin(source): a checkFormatPlugin result to return instead of ok (no missing plugin)
 *   fixedIn: version from which runRepro passes (null: every version fails)
 *   outcomeFor(version, tz): a runRepro outcome for that version in that zone, or a falsy value for the default
 *   installs: { [version]: outcome }  (default 'cached')
 *   prepare: a prepareWorktree result to return instead ('failed' ...)
 *   reset: a resetWorktree result to return instead
 *   reproThrow(version): throw from runRepro when it returns true
 *   writeRecordThrow(): throw from writeRecord when it returns an Error
 *   Gate tools (only called with config.gate):
 *   toForkTest(input): a toForkTest result to return instead of the default converted file
 *   lintForkTest(input): a lintForkTest result to return (or throw) instead of the default ok, text unchanged
 *   openPr(input): an openPr result to return instead of 'opened' #14
 *   gate: queue of { outcome: 'passed'|'failed'|'timeout', issues? } for sonarGate (default passed)
 *   merge: a mergeRegressionPr result, or a function(input) giving (or throwing) one, instead of 'merged'
 *   coverage: a sonarCoverage result to return instead of ok 99.1 → 99.3
 *   closePr: a closePr result to return instead of 'closed'
 *   closeStalePr(input): a closeStalePr result to return (or throw) instead of 'none' (no stale PR)
 */
export function makeTools(scenario = {}) {
  const calls = {};
  const note = (name, input) => {
    (calls[name] ??= []).push(input);
  };
  const tools = {};
  for (const [name, fn] of Object.entries(REAL_STEP_TOOLS)) {
    tools[name] = (...args) => {
      note(name, args[0]);
      return fn(...args);
    };
  }

  tools.fetchIssue = async (input) => {
    note('fetchIssue', input);
    const issue = scenario.issues && input.number in scenario.issues ? scenario.issues[input.number] : bugIssue(input.number);
    if (issue === 'throw') throw new Error('GitHub unreachable');
    if (issue === 'rate_limited') return { outcome: 'rate_limited', fetchedAt: null, resetAt: '2026-12-20T02:00:00Z', issue: null };
    if (issue === null) return { outcome: 'not_found', fetchedAt: null, resetAt: null, issue: null };
    return { outcome: 'cache', fetchedAt: '2026-12-19T00:00:00.000Z', resetAt: null, issue };
  };

  tools.npmVersions = async (input) => {
    note('npmVersions', input);
    if (scenario.npmThrow) throw new Error('npm registry unreachable');
    return npmData();
  };

  tools.recallLesson = async (input) => {
    note('recallLesson', input);
    return scenario.recallLesson ? scenario.recallLesson(input) : REAL_STEP_TOOLS.recallLesson(input);
  };

  tools.prepareWorktree = async (input) => {
    note('prepareWorktree', input);
    const dir = path.join(input.workRoot, `issue-${input.issue}`);
    if (scenario.prepare) return { dir, ref: 'dev', ...scenario.prepare };
    const existed = existsSync(dir);
    mkdirSync(dir, { recursive: true });
    return { outcome: existed ? 'reused' : 'created', dir, ref: 'dev' };
  };

  tools.resetWorktree = async (input) => {
    note('resetWorktree', input);
    if (scenario.reset) return { dir: input.dir, ...scenario.reset };
    rmSync(path.join(input.dir, 'proof.test.cjs'), { force: true });
    return { outcome: 'clean', dir: input.dir };
  };

  tools.runTirion = async (input) => {
    note('runTirion', input);
    note(`runTirion:${input.role}`, input);
    if (input.role === 'reproducer') {
      const r = (scenario.reproducer ?? []).shift() ?? { kind: 'good' };
      if (r.before) await r.before(input);
      const cost = 'cost' in r ? r.cost : 0.2;
      if (r.kind === 'timeout') return { outcome: 'timeout', output: null, costUsd: cost, modelRequests: null, exitCode: 143, reason: 'exit_143' };
      if (r.kind === 'failed') return { outcome: 'failed', output: null, costUsd: cost, modelRequests: 2, exitCode: 1, reason: 'boom' };
      if (r.kind !== 'missing') writeFileSync(path.join(input.cwd, 'proof.test.cjs'), proofSource(r.kind));
      return { outcome: 'ok', output: 'Wrote proof.test.cjs.', costUsd: cost, modelRequests: 3, exitCode: 0, reason: null };
    }
    const s = (scenario.sceptic ?? []).shift() ?? { veto: false, reason: 'Faithful to the report.' };
    if (s.before) await s.before(input);
    const cost = 'cost' in s ? s.cost : 0.05;
    const modelRequests = 'requests' in s ? s.requests : 1;
    if (s.outcome) {
      return { outcome: s.outcome, output: s.output ?? null, costUsd: cost, modelRequests, exitCode: s.outcome === 'timeout' ? 143 : 0, reason: s.reason ?? null };
    }
    return { outcome: 'ok', output: { reason: s.reason, mistakenReport: s.mistakenReport ?? false, veto: s.veto }, costUsd: cost, modelRequests, exitCode: 0, reason: null };
  };

  tools.installVersion = async (input) => {
    note('installVersion', input);
    const outcome = scenario.installs?.[input.version] ?? 'cached';
    return { outcome, version: input.version, dir: path.join(input.cacheDir, 'dayjs', input.version), reason: outcome === 'cached' ? 'marker_ok' : 'no_such_version' };
  };

  tools.runRepro = async (input) => {
    note('runRepro', input);
    const version = input.expectedVersion;
    if (scenario.reproThrow?.(version)) throw new Error(`runRepro crashed on ${version}`);
    const kind = kindOf(readFileSync(input.testFile, 'utf8'));
    let outcome;
    if (kind === 'crash') outcome = 'crashed';
    else if (scenario.outcomeFor?.(version, input.tz)) outcome = scenario.outcomeFor(version, input.tz);
    else if (scenario.outcomes?.[version]) outcome = scenario.outcomes[version];
    else if (scenario.fixedIn && compareVersions(version, scenario.fixedIn) >= 0) outcome = 'passed';
    else outcome = 'failed_assertion';
    const assertions = expectedOf(kind).map((expected) => ({ method: 'equal', expected }));
    const message = outcome === 'crashed' ? scenario.crashMessage : undefined;
    return { ...makeRun(version, outcome, GOOD_EXPECTED, input.tz, message), assertions };
  };

  tools.checkFormatPlugin = (source) => {
    note('checkFormatPlugin', source);
    return scenario.checkFormatPlugin?.(source) ?? { ok: true, reasons: [] };
  };

  tools.writeRecord = async (input) => {
    note('writeRecord', input);
    const error = scenario.writeRecordThrow?.();
    if (error) throw error;
    return REAL_STEP_TOOLS.writeRecord(input);
  };

  tools.toForkTest = (input) => {
    note('toForkTest', input);
    if (scenario.toForkTest) return scenario.toForkTest(input);
    return { ok: true, path: `test/nightshift/issue-${input.issue}.test.js`, text: `// converted\n${input.source}`, bodyStartLine: 2 };
  };

  tools.lintForkTest = async (input) => {
    note('lintForkTest', input);
    if (scenario.lintForkTest) return scenario.lintForkTest(input);
    return { ok: true, text: input.text, fixed: false, errors: [] };
  };

  tools.openPr = async (input) => {
    note('openPr', input);
    if (scenario.openPr) return scenario.openPr(input);
    return {
      outcome: 'opened', number: 14, url: 'https://github.com/fork/dayjs/pull/14', headSha: HEAD_SHA,
      branch: `nightshift/issue-${input.issue}-test`, baseSha: 'b'.repeat(40), reason: null, summary: `opened #14 ${HEAD_SHA.slice(0, 12)}`,
    };
  };

  tools.sonarGate = async (input) => {
    note('sonarGate', input);
    const answer = (scenario.gate ?? []).shift() ?? { outcome: 'passed' };
    if (answer.outcome === 'timeout') {
      return { outcome: 'timeout', reason: 'gate_timeout', gateStatus: null, analysedSha: null, issues: [], issueCount: 0, polls: 3, lastNote: null, summary: 'timeout gate_timeout' };
    }
    if (answer.outcome === 'failed') {
      const issues = answer.issues ?? [{
        key: 'K1', rule: 'javascript:S2699', severity: 'MAJOR', file: `test/nightshift/issue-${input.pullRequest}.test.js`, line: 3,
        message: 'Add at least one assertion to this test case.',
      }];
      return { outcome: 'failed', reason: 'new_issues', gateStatus: 'OK', analysedSha: input.headSha, issues, issueCount: issues.length, polls: 1, lastNote: null, summary: 'failed new_issues' };
    }
    return { outcome: 'passed', reason: 'ok', gateStatus: 'OK', analysedSha: input.headSha, issues: [], issueCount: 0, polls: 1, lastNote: null, summary: 'passed' };
  };

  tools.mergeRegressionPr = async (input) => {
    note('mergeRegressionPr', input);
    if (typeof scenario.merge === 'function') return scenario.merge(input);
    if (scenario.merge) return scenario.merge;
    return { outcome: 'merged', reason: null, number: input.number, headSha: input.headSha, ci: [], summary: `merged #${input.number}` };
  };

  tools.closePr = async (input) => {
    note('closePr', input);
    if (scenario.closePr) return scenario.closePr;
    return { outcome: 'closed', number: input.number, summary: `closed #${input.number}` };
  };

  tools.closeStalePr = async (input) => {
    note('closeStalePr', input);
    if (scenario.closeStalePr) return scenario.closeStalePr(input);
    const branch = `nightshift/${input.nightId}/issue-${input.issue}-${input.kind}`;
    return { outcome: 'none', number: null, branch, summary: `none ${branch}` };
  };

  tools.sonarCoverage = async (input) => {
    note('sonarCoverage', input);
    if (scenario.coverage) return scenario.coverage;
    return { outcome: 'ok', before: 99.1, after: 99.3, change: 0.2, reason: null };
  };

  const count = (name) => (calls[name] ?? []).length;
  return { tools, calls, count, scenario };
}

const stacks = new WeakMap();

/** Registers a cleanup; a test's cleanups run last-in first-out (so a store closes before its folder is removed). */
export function defer(t, fn) {
  let stack = stacks.get(t);
  if (!stack) {
    stack = [];
    stacks.set(t, stack);
    t.after(async () => {
      while (stack.length) await stack.pop()();
    });
  }
  stack.push(fn);
}

/** A temp project root whose name holds spaces, removed after the test. */
export async function tempRoot(t, prefix = 'still broken wf ') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  defer(t, () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return root;
}

/**
 * Opens (or reopens) the SQLite checkpoint store at `dbFile` and returns a run function for one issue's thread.
 * The store is closed after the test.
 */
export async function openRunner(t, dbFile) {
  const { createOmega, createWorkflowCheckpointer, SqliteWorkflowRunStore } = await import('@future-agi/omega-core');
  const { buildIssueWorkflow, threadIdFor } = await import('../../../src/workflow/issue_workflow.js');
  mkdirSync(path.dirname(dbFile), { recursive: true });
  const store = await SqliteWorkflowRunStore.open(dbFile);
  defer(t, () => store.close());
  const checkpointer = createWorkflowCheckpointer({ store, durability: 'sync' });
  const app = createOmega({ journal: false });
  const run = ({ root, tools, issue = 929, onEvent, drain, config = {} }) => {
    const built = buildIssueWorkflow({ config: baseConfig(root, config), tools });
    return app.runWorkflow(built, { issue }, { threadId: threadIdFor(issue), checkpointer, onEvent, drain });
  };
  const state = (issue = 929) => app.getWorkflowState(threadIdFor(issue), { checkpointer });
  return { run, state, app, store, checkpointer };
}

export function baseConfig(root, extra = {}) {
  return {
    root,
    forkDir: path.join(root, 'fork clone'),
    workRoot: path.join(root, 'work dir'),
    tirionExe: path.join(root, 'bin', 'tirion.exe'),
    nightId: NIGHT_ID,
    reproducerModel: 'claude-opus-5-5',
    scepticModel: 'claude-sonnet-5-5',
    costCapUsd: 1,
    fetch: async () => {
      throw new Error('tests never call the network');
    },
    ...extra,
  };
}
