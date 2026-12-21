// Shared fakes for the Fixer tests (fix steps, fix workflow, fix CLI). Written from the contracts only.
// Nothing here spawns a process or touches the network: every tool a fix step calls is a fake below, a pure real tool
// (wrapped so its calls are counted), or the real ledger in a temp folder.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeRecord } from '../../../src/tools/ledger.js';
import { REAL_FIX_TOOLS, createFixDeps } from '../../../src/workflow/fix_workflow.js';

export const NOW = Date.UTC(2026, 11, 20, 1, 2, 3);
export const NIGHT = 'night-2026-12-20';
export const KEY = '0123456789abcdef-night-key';
export const HEAD_SHA = 'ab12'.repeat(10);
export const BASE_SHA = 'cd34'.repeat(10);
export const PR_URL = 'https://github.com/Jaisheesh-2006/dayjs-nightshift/pull/14';
export const GITHUB_TOKEN = 'ghp_test_token_value';
export const SONAR_TOKEN = 'sqp_test_token_value';

/** The suppression marker, built so this file never holds it as a literal. */
export const MARKER = 'NO' + 'SONAR';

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
export async function tempRoot(t, prefix = 'still broken fix ') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  defer(t, () => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return root;
}

export function bugIssue(number = 929) {
  return {
    number,
    title: `customParseFormat strict mode bug ${number}`,
    body: 'dayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true).toISOString() returns Invalid Date',
    createdAt: '2020-06-11T00:00:00Z',
    labels: [],
    state: 'open',
    url: `https://github.com/iamkun/dayjs/issues/${number}`,
  };
}

/** A proof the fork's Jest can run (it passes checkProofSource's rules and toForkTest converts it). */
export function goodProof(issue = 929) {
  return [
    `// proof for ${issue}`,
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const dayjs = require('dayjs');",
    "test('strict parse', () => { assert.equal(dayjs('2018-04-01').toISOString(), '2018-04-01T00:00:00.000Z'); });",
    '',
  ].join('\n');
}

/** A proof toForkTest refuses: it requires a module the fork cannot run it with. */
export function fsProof() {
  return "const fs = require('fs');\nconst test = require('node:test');\ntest('x', () => { fs.readFileSync('x'); });\n";
}

export function fixConfig(root, extra = {}) {
  return {
    root,
    forkDir: path.join(root, 'fork clone'),
    workRoot: path.join(root, 'work dir'),
    tirionExe: path.join(root, 'bin', 'tirion.exe'),
    nightId: NIGHT,
    reproducerModel: 'claude-opus-5-5',
    scepticModel: 'claude-sonnet-5-5',
    costCapUsd: 1,
    fetch: async () => {
      throw new Error('tests never call the network');
    },
    gate: true,
    token: GITHUB_TOKEN,
    sonarToken: SONAR_TOKEN,
    gateIntervalMs: 10,
    gateTimeoutMs: 1000,
    mergeTimeoutMs: 100,
    ...extra,
  };
}

/** The ledger folder of one night (default NIGHT), where the fix pass reads and writes its records. */
export const ledgerDirOf = (root, nightId = NIGHT) => path.join(root, 'runs', 'ledger', nightId);
export const workDirOf = (root, issue) => path.join(root, 'work dir', `issue-${issue}`);

/**
 * Writes the issue's ledger record (real writeRecord) and, unless `proof` is null, its proof file under <root>/proofs.
 * extra overrides record fields.
 */
export async function seedIssue(root, issue, { proof = goodProof(issue), extra = {} } = {}) {
  const proofFile = proof === null ? null : `proofs/${issue}.test.cjs`;
  if (proof !== null) {
    mkdirSync(path.join(root, 'proofs'), { recursive: true });
    writeFileSync(path.join(root, proofFile), proof);
  }
  const record = {
    issue,
    title: bugIssue(issue).title,
    verdict: 'still_broken',
    reason: 'fails_today',
    proofFile,
    tz: 'UTC',
    versions: { reported: '1.8.28', latest: '1.11.13', fix: null },
    runs: [],
    commit: null,
    failingLine: null,
    duplicateOf: null,
    gate: {
      mode: 'sonar',
      testPr: { number: 9, url: 'https://github.com/Jaisheesh-2006/dayjs-nightshift/pull/9', headSha: HEAD_SHA, outcome: 'opened' },
      sonar: { outcome: 'passed', reason: 'ok', rules: [], issueCount: 0 },
      merge: null,
      coverage: null,
      publish: 'left_open',
    },
    costUsd: 0.31,
    ...extra,
  };
  await writeRecord({ dir: ledgerDirOf(root), record, now: () => NOW });
  return record;
}

/** Text of `git diff --no-color HEAD` for the given files: { path, kind: 'modify'|'add'|'delete', added: string[] }. */
export function diffOf(files) {
  return files.map(({ path: file, kind = 'modify', added = [] }) => {
    if (kind === 'delete') {
      return `diff --git a/${file} b/${file}\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/${file}\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-gone\n`;
    }
    const body = added.map((line) => `+${line}\n`).join('');
    if (kind === 'add') {
      return `diff --git a/${file} b/${file}\nnew file mode 100644\nindex 0000000..2222222\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1,${added.length} @@\n${body}`;
    }
    return `diff --git a/${file} b/${file}\nindex 1111111..2222222 100644\n--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,${added.length + 1} @@\n context\n${body}`;
  }).join('');
}

/** The default change a fake Tirion "makes": two added lines in one source file. */
export const SRC_DIFF = diffOf([{ path: 'src/plugin/utc/index.js', added: ['const offset = 0;', 'return offset;'] }]);

/** `n` added lines in one source file. */
export const bigDiff = (n) => diffOf([{ path: 'src/index.js', added: Array.from({ length: n }, (_, i) => `const v${i} = ${i};`) }]);

/** A queue whose last entry repeats. */
function nextOf(queue, fallback) {
  if (!queue || queue.length === 0) return fallback;
  return queue.length > 1 ? queue.shift() : queue[0];
}

export function okRepo(number = 14) {
  return {
    outcome: 'opened',
    branch: 'nightshift/issue-929-fix',
    number,
    url: `https://github.com/Jaisheesh-2006/dayjs-nightshift/pull/${number}`,
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    reason: null,
    summary: `opened #${number} ${HEAD_SHA.slice(0, 12)}`,
  };
}

export function passedGate() {
  return { outcome: 'passed', reason: 'ok', gateStatus: 'OK', analysedSha: HEAD_SHA, issues: [], issueCount: 0, polls: 1, lastNote: null, summary: 'passed' };
}

export function passedCi() {
  return { state: 'passed', runs: [{ name: 'check / lint-and-test', status: 'completed', conclusion: 'success' }] };
}

/**
 * The fake git runner. scenario.diffs: queue of `git diff` outputs (the last repeats; default SRC_DIFF).
 * scenario.gitFail: { fetch?, checkout?, add?, diff? } → that command exits 128.
 */
export function makeRun(scenario = {}) {
  const calls = [];
  const run = async (file, args = [], options = {}) => {
    calls.push({ file, args: [...args], options, text: args.join(' ') });
    const text = args.join(' ');
    const fail = (name) => ({ code: 128, stdout: '', stderr: `fatal: ${name} failed` });
    if (/\bfetch\b.*\borigin\b.*\bdev\b/.test(text)) return scenario.gitFail?.fetch ? fail('fetch') : { code: 0, stdout: '', stderr: '' };
    if (/\bcheckout --detach --force origin\/dev\b/.test(text)) return scenario.gitFail?.checkout ? fail('checkout') : { code: 0, stdout: '', stderr: '' };
    if (/\badd --intent-to-add --all\b/.test(text)) return scenario.gitFail?.add ? fail('add') : { code: 0, stdout: '', stderr: '' };
    if (/\bdiff --no-color HEAD\b/.test(text)) {
      if (scenario.gitFail?.diff) return fail('diff');
      scenario.diffs ??= [SRC_DIFF];
      return { code: 0, stdout: nextOf(scenario.diffs, SRC_DIFF), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls, texts: () => calls.map((c) => c.text) };
}

/**
 * Builds the fake tools. scenario (mutable, read at call time):
 *   tirion: queue of { kind: 'ok'|'timeout'|'failed'|'throw', cost?, requests? }  (default one ok, last repeats)
 *   prepare: a prepareWorktree result to return instead ({ outcome: 'failed', step: 'clone' } ...); or a queue via prepareQueue
 *   reset: a resetWorktree result to return instead
 *   pr: queue of openPr results (default opened #14)   prThrow: Error to throw from openPr
 *   sonar: queue of sonarGate results (default passed)  ci: queue of ciState results (default passed)
 *   sonarThrow, ciThrow: an Error to throw every time, or a function giving the Error (or null) for each call
 *   issues: { [n]: issue }
 *   lintForkTest(input): a lintForkTest result to return (or throw) instead of the default ok, text unchanged
 */
export function makeFixTools(scenario = {}) {
  const calls = {};
  const note = (name, input) => {
    (calls[name] ??= []).push(input);
  };
  const tools = {};
  for (const [name, fn] of Object.entries(REAL_FIX_TOOLS)) {
    tools[name] = (...args) => {
      note(name, args[0]);
      return fn(...args);
    };
  }

  tools.fetchIssue = async (input) => {
    note('fetchIssue', input);
    const issue = scenario.issues?.[input.number] ?? bugIssue(input.number);
    return { outcome: 'cache', fetchedAt: '2026-12-19T00:00:00.000Z', resetAt: null, issue };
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
    return { outcome: 'clean', dir: input.dir };
  };

  tools.runTirion = async (input) => {
    note('runTirion', input);
    note(`runTirion:${input.role}`, input);
    const r = nextOf(scenario.tirion, { kind: 'ok' });
    if (r.kind === 'throw') throw new Error(r.message ?? 'tirion exploded');
    const cost = 'cost' in r ? r.cost : 0.3;
    if (r.kind === 'timeout') return { outcome: 'timeout', output: null, costUsd: cost, modelRequests: null, exitCode: 143, reason: 'exit_143' };
    if (r.kind === 'failed') return { outcome: 'failed', output: null, costUsd: cost, modelRequests: 2, exitCode: 1, reason: 'boom' };
    return { outcome: 'ok', output: 'The cause was an off-by-one; I changed the offset.', costUsd: cost, modelRequests: r.requests ?? 4, exitCode: 0, reason: null };
  };

  tools.lintForkTest = async (input) => {
    note('lintForkTest', input);
    if (scenario.lintForkTest) return scenario.lintForkTest(input);
    return { ok: true, text: input.text, fixed: false, errors: [] };
  };

  tools.openPr = async (input) => {
    note('openPr', input);
    if (scenario.prThrow) throw scenario.prThrow;
    return nextOf(scenario.pr, okRepo());
  };

  tools.sonarGate = async (input) => {
    note('sonarGate', input);
    const error = typeof scenario.sonarThrow === 'function' ? scenario.sonarThrow() : scenario.sonarThrow;
    if (error) throw error;
    return nextOf(scenario.sonar, passedGate());
  };

  tools.ciState = async (input) => {
    note('ciState', input);
    const error = typeof scenario.ciThrow === 'function' ? scenario.ciThrow() : scenario.ciThrow;
    if (error) throw error;
    if ((calls.ciState ?? []).length > 2000) throw new Error('ciState polled without end');
    return nextOf(scenario.ci, passedCi());
  };

  const count = (name) => (calls[name] ?? []).length;
  return { tools, calls, count, scenario };
}

/** A mutable clock whose sleep advances it, so a poll loop ends without waiting. */
export function makeClock(start = NOW) {
  const clock = { t: start, sleeps: [] };
  clock.now = () => clock.t;
  clock.sleep = async (ms) => {
    clock.sleeps.push(ms);
    clock.t += ms;
  };
  return clock;
}

/** createFixDeps over fakes: { deps, fake, git, clock }. */
export function makeFixDeps(root, scenario = {}, { config = {}, chainHead } = {}) {
  const fake = makeFixTools(scenario);
  const git = makeRun(scenario);
  const clock = makeClock();
  const deps = createFixDeps({
    config: fixConfig(root, config),
    tools: fake.tools,
    now: clock.now,
    run: git.run,
    sleep: clock.sleep,
    ...(chainHead ? { chainHead } : {}),
  });
  return { deps, fake, git, clock };
}

/** A changed fixer output, as fixPrStep takes it. */
export function changedFix(extra = {}) {
  return {
    attempt: 1,
    outcome: 'changed',
    reason: null,
    paths: ['src/plugin/utc/index.js'],
    proofFile: 'proofs/929.test.cjs',
    addedLines: 2,
    costUsd: 0.3,
    modelRequests: 4,
    summary: 'changed 1 file, 2 added lines',
    ...extra,
  };
}

/** A ready fix_pr output, as fixGateStep takes it. */
export function readyPr(extra = {}) {
  return { attempt: 1, ready: true, outcome: 'opened', number: 14, url: PR_URL, headSha: HEAD_SHA, reason: null, summary: 'opened #14', ...extra };
}
