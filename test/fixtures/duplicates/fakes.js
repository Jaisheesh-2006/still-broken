// Shared fakes for the duplicate check and the morning pass. Written from the contracts only.
// Nothing here spawns a process or touches the network; the ledger is the real one in a temp folder.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readRecord, writeRecord } from '../../../src/tools/ledger.js';
import { auditDir, verifyLog } from '../../../src/cli/verify_log.js';
import { REAL_DUP_TOOLS } from '../../../src/workflow/duplicate_pass.js';
import { LATEST, NIGHT_ID, NOW, baseConfig, makeRun, npmData } from '../workflow/fakes.js';

export const NIGHT = NIGHT_ID;
export const EARLIER = 'night-2026-12-19';
export const KEY = '0123456789abcdef-night-key';
export const YES = Object.freeze({ reason: 'Both build the Date with a two-digit year.', same_bug: true });
export const NO = Object.freeze({ reason: 'Two causes.', same_bug: false });
export const SCEPTIC_COST = 0.05;
export const SEED_COST = 0.31;

export const near = (a, b) => Math.abs(a - b) < 1e-9;
export const ledgerOf = (root, nightId = NIGHT) => path.join(root, 'runs', 'ledger', nightId);
export const proofPath = (root, issue) => path.join(root, 'proofs', `${issue}.test.cjs`);
export const recordOf = (root, issue, nightId = NIGHT) => readRecord({ dir: ledgerOf(root, nightId), issue });

export function dupIssue(number) {
  return {
    number, title: `Year 1 is wrong ${number}`, body: 'dayjs("0001-01-01").year() gives 1901', createdAt: '2020-06-11T00:00:00Z',
    labels: [], state: 'open', url: `https://github.com/iamkun/dayjs/issues/${number}`,
  };
}

/** A proof that passes checkProofSource and holds `input`, loading `plugins`. */
export function proofOf({ input = '0001-01-01', plugins = [] } = {}) {
  return [
    "const test = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const dayjs = require('dayjs');",
    ...plugins.map((p) => `dayjs.extend(require('dayjs/plugin/${p}'));`),
    `test('year', () => { assert.equal(dayjs('${input}').year(), 1); });`,
    '',
  ].join('\n');
}

/** Writes one still_broken record (extra overrides fields) and, unless source is null, its proof file. */
export async function seed(root, issue, { nightId = NIGHT, source = proofOf(), at = NOW, ...extra } = {}) {
  if (source !== null) {
    mkdirSync(path.join(root, 'proofs'), { recursive: true });
    writeFileSync(proofPath(root, issue), source);
  }
  return writeRecord({
    dir: ledgerOf(root, nightId),
    record: {
      issue, title: dupIssue(issue).title, verdict: 'still_broken', reason: 'fails_today', proofFile: `proofs/${issue}.test.cjs`, tz: 'UTC',
      costUsd: SEED_COST, nightId, ...extra,
    },
    now: () => at,
  });
}

/**
 * The fake tools; every call is counted in `calls`. scenario, read at call time:
 *   links: { [n]: number[] | 'throw' | 'rate_limited' }   issues: { [n]: null } (GitHub can't give it)
 *   outcomes: { [n]: runRepro outcome }, default 'failed_assertion'
 *   installs: queue of installVersion outcomes, then 'cached'
 *   sceptic: { '<newer>-<older>' : answer[] }  answers: an output object, a whole result ({ outcome }) or an Error; default YES
 *   keepReal: names of tools left real
 */
export function makeDupTools(scenario = {}) {
  const calls = {};
  const note = (name, input) => { (calls[name] ??= []).push(input); };
  const fakes = {
    fetchIssue: async ({ number }) => {
      const issue = scenario.issues && number in scenario.issues ? scenario.issues[number] : dupIssue(number);
      return { outcome: issue ? 'cache' : 'not_found', fetchedAt: null, resetAt: null, issue };
    },
    fetchLinks: async ({ number }) => {
      const links = scenario.links?.[number] ?? [];
      if (links === 'throw') throw new Error('GitHub unreachable');
      if (links === 'rate_limited') return { outcome: 'rate_limited', fetchedAt: null, resetAt: null, links: [] };
      return { outcome: 'network', fetchedAt: '2026-12-20T00:00:00.000Z', resetAt: null, links };
    },
    npmVersions: async () => npmData(),
    installVersion: async ({ version, cacheDir }) => ({
      outcome: scenario.installs?.shift() ?? 'cached', version, dir: path.join(cacheDir, 'dayjs', version), reason: 'x',
    }),
    runRepro: async ({ testFile, expectedVersion, tz }) => {
      readFileSync(testFile);
      return makeRun(expectedVersion, scenario.outcomes?.[Number.parseInt(path.basename(testFile), 10)] ?? 'failed_assertion', '1', tz);
    },
    runTirion: async ({ issue, nightId }) => {
      const answer = scenario.sceptic?.[`${issue}-${nightId.split('-dup-')[1]}`]?.shift() ?? YES;
      if (answer instanceof Error) throw answer;
      const base = { outcome: 'ok', output: answer, costUsd: SCEPTIC_COST, modelRequests: 1, exitCode: 0, reason: null };
      return answer.outcome ? { ...base, output: null, ...answer } : base;
    },
  };
  const tools = {};
  for (const [name, real] of Object.entries(REAL_DUP_TOOLS)) {
    const fn = fakes[name] && !scenario.keepReal?.includes(name) ? fakes[name] : real;
    tools[name] = (...args) => {
      note(name, args[0]);
      return fn(...args);
    };
  }
  return { tools, calls, count: (name) => (calls[name] ?? []).length };
}

export const dupConfig = (root, extra = {}) => baseConfig(root, { token: 'gh-token', ...extra });

export const bothFail = (root, newer, older) => ({
  outcome: 'both_fail', reason: null, latest: LATEST, proofs: [proofPath(root, newer), proofPath(root, older)], summary: `both fail on ${LATEST}`,
});

// ---------- a pass's log ----------

export const logFileOf = (root, id = `${NIGHT}-dup`) => path.join(root, 'runs', `${id}.log`);
export const stepOf = (line) => line.split('  ')[2];
export const resultOf = (line) => line.split('  ')[3];
export const linesOf = (root, id) => readFileSync(logFileOf(root, id), 'utf8').split('\n').filter(Boolean);

/** verifyLog's result for a pass's finished log and chain. */
export function verifyPass(root, id = `${NIGHT}-dup`) {
  return verifyLog({ dir: auditDir(root, id), key: KEY, logFile: logFileOf(root, id), print: () => {} });
}
