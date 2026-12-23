import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { checkFormatPlugin, checkProofSource, checkTest } from '../tools/check_test.js';
import { fetchIssue } from '../tools/fetch_issues.js';
import { installVersion, npmVersions } from '../tools/install_version.js';
import { MANUAL_LEDGER, nightLedgerDir, writeRecord } from '../tools/ledger.js';
import { appendLog } from '../tools/log.js';
import { pickCandidates } from '../tools/pick_candidates.js';
import { runRepro } from '../tools/run_repro.js';
import { decideVerdict } from '../tools/verdict.js';
import { isVersion } from '../tools/versions.js';
import { isEntryPoint, parseIssueNumber, projectDirs } from './common.js';

const REAL_TOOLS = {
  checkProofSource, checkFormatPlugin,
  fetchIssue, npmVersions, pickCandidates, installVersion, runRepro, checkTest, decideVerdict, writeRecord, appendLog,
};
const FLAGS = { '--tz': 'tz', '--version': 'reportedVersion', '--fix': 'fixVersion', '--attempt': 'attempt' };

/**
 * Parses `npm run record -- <issue> <testFile> [--tz <zone>] [--version <x.y.z>] [--fix <x.y.z>] [--attempt <n>]`. Pure.
 * @param {string[]} argv  The arguments after the script name.
 * @returns {{ ok: true, options: { issue: number, testFile: string, tz: string, reportedVersion: string|null,
 *   fixVersion: string|null, attempt: number } } | { ok: false, error: string }}
 *   Defaults: tz 'UTC', reportedVersion null, fixVersion null, attempt 1. Flags may come before, between or after the two
 *   positional arguments. ok false (with a non-empty error) when: the issue is not a positive integer written in digits;
 *   testFile is missing; there are more than two positionals; a flag has no value; --version or --fix is not 'x.y.z';
 *   --attempt is not a positive integer; an unknown flag is given.
 * @example parseRecordArgs(['929', 'proofs/929.test.cjs', '--tz', 'Europe/London'])
 *   // → { ok: true, options: { issue: 929, testFile: 'proofs/929.test.cjs', tz: 'Europe/London', reportedVersion: null, fixVersion: null, attempt: 1 } }
 */
export function parseRecordArgs(argv) {
  const flags = { tz: 'UTC', reportedVersion: null, fixVersion: null, attempt: '1' };
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    if (!(arg in FLAGS)) return { ok: false, error: `unknown flag ${arg}` };
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) return { ok: false, error: `${arg} needs a value` };
    flags[FLAGS[arg]] = value;
    i += 1;
  }
  if (positionals.length > 2) return { ok: false, error: 'expected <issue> <testFile> only' };
  const issue = parseIssueNumber(positionals[0]);
  if (issue === null) return { ok: false, error: 'issue must be a positive integer' };
  if (!positionals[1]) return { ok: false, error: 'testFile is required' };
  for (const key of ['reportedVersion', 'fixVersion']) {
    if (flags[key] !== null && !isVersion(flags[key])) return { ok: false, error: `${key} must be x.y.z` };
  }
  const attempt = parseIssueNumber(flags.attempt);
  if (attempt === null) return { ok: false, error: '--attempt must be a positive integer' };
  return { ok: true, options: { issue, testFile: positionals[1], ...flags, attempt } };
}

function runSummary(run, version) {
  return {
    version, outcome: run.outcome, reason: run.reason, tz: run.tz, tzOffsetMinutes: run.tzOffsetMinutes,
    tests: run.tests, failures: run.failures,
  };
}

/**
 * Takes one issue and one reproducing test through the proof tools and records the verdict.
 * @param {object} input
 * @param {number} input.issue
 * @param {string} input.testFile        Relative to root, or absolute.
 * @param {string} [input.tz='UTC']
 * @param {string|null} [input.reportedVersion=null]  Overrides the version pickCandidates finds.
 * @param {string|null} [input.fixVersion=null]       Passed to decideVerdict (finding it is a later phase).
 * @param {number} [input.attempt=1]                  Passed to decideVerdict with maxAttempts 2.
 * @param {string} [input.root=process.cwd()]
 * @param {string} [input.token]  GitHub token, passed to fetchIssue only.
 * @param {typeof fetch} [input.fetch=globalThis.fetch]
 * @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]
 * @param {string} [input.nightId]  Default 'manual-<YYYY-MM-DD of now() in UTC>'.
 * @param {object} [input.tools]  checkProofSource, checkFormatPlugin, fetchIssue, npmVersions, pickCandidates, installVersion, runRepro, checkTest,
 *   decideVerdict, writeRecord, appendLog; missing ones are the real modules.
 * @returns {Promise<{ exitCode: 0|1|2, reason: string, verdict: string|null, record: object|null }>}
 *
 * Folders (all under root): ledger `runs/ledger/manual` (whatever nightId is), logs `runs`, cache `.cache`, saved proofs `proofs`.
 * Steps, in order; each one that runs appends one log line (step name in quotes):
 *   1. testFile does not exist → exitCode 2, reason 'test_file_missing' (no tool called, nothing logged).
 *   1b. checkProofSource(<the test file's text, read as UTF-8>) is not ok → exitCode 2, reason
 *      'unsafe_proof:<its reasons joined by ,>' (e.g. 'unsafe_proof:require_not_allowed,marker_in_source'). No other tool
 *      is called (no fetch, install or run), nothing is logged, no ledger record is written and the proof is not copied.
 *   2. 'fetch_issue': outcome other than network/cache/stale_cache, or issue null → 2, 'issue_unavailable'.
 *   3. 'npm_versions': rejects → 2, 'npm_unavailable'. Otherwise latestVersion = its latest.
 *   4. 'pick_candidates' (only when reportedVersion is null): dropped → 2, 'dropped:<reason>'.
 *   5. 'install' per distinct version (reported, then latest): not installed/cached → 2, 'install_failed:<version>'.
 *   6. 'run_repro' per distinct version.
 *   7. 'check_test': checkFormatPlugin(<the test file's text>), then checkTest on title + '\n' + body, the latest
 *      run's assertions and source: <the test file's text>; reasons are the first's then the second's, ok when there are none. Logged as 'ok', 'ok, <n> not
 *      in the issue' when checkTest's notFound has n > 0 values (no Sceptic runs here, so check those yourself), or the
 *      reasons joined by ','.
 *   8. 'verdict': check_test not ok → verdict null, reason 'check_test:<reasons>'; decideVerdict not final →
 *      verdict null, reason 'retry:<reason>'; else its verdict and reason.
 *   9. The test file is copied to <root>/proofs/<issue>.test.cjs.
 *  10. 'ledger': writeRecord with issue, title, verdict, reason, proofFile, tz, versions, runs, costUsd 0.
 * exitCode 0 when a verdict was reached, else 1. Prints '#<issue> <verdict or "no verdict"> (<reason>)' at the end.
 * Every exitCode-2 result has verdict null and record null and writes no ledger record.
 */
export async function recordIssue(input) {
  const {
    issue, testFile, tz = 'UTC', reportedVersion: givenVersion = null, fixVersion = null, attempt = 1,
    root = process.cwd(), token, fetch = globalThis.fetch, now = Date.now, print = console.log,
  } = input;
  const tools = { ...REAL_TOOLS, ...input.tools };
  const nightId = input.nightId ?? `manual-${new Date(now()).toISOString().slice(0, 10)}`;
  const { ledgerDir, runsDir, cacheDir, proofsDir } = projectDirs(root);
  const testPath = path.resolve(root, testFile);
  const fail = (reason) => {
    print(`error: ${reason}`);
    return { exitCode: 2, reason, verdict: null, record: null };
  };
  const log = (step, result) => tools.appendLog({ runsDir, nightId, issue, step, result, now });

  if (!existsSync(testPath)) return fail('test_file_missing');
  const source = await readFile(testPath, 'utf8');
  const screen = tools.checkProofSource(source);
  if (!screen.ok) return fail(`unsafe_proof:${screen.reasons.join(',')}`);

  const fetched = await tools.fetchIssue({ number: issue, token, fetch, cacheDir, now });
  await log('fetch_issue', fetched.outcome);
  if (!['network', 'cache', 'stale_cache'].includes(fetched.outcome) || !fetched.issue) return fail('issue_unavailable');
  const { title, body } = fetched.issue;

  let npm;
  try {
    npm = await tools.npmVersions({ fetch, cacheDir, now });
  } catch {
    await log('npm_versions', 'error');
    return fail('npm_unavailable');
  }
  await log('npm_versions', `latest ${npm.latest}`);

  let reportedVersion = givenVersion;
  if (reportedVersion === null) {
    const picked = tools.pickCandidates({ issues: [fetched.issue], npm });
    const drop = picked.dropped[0];
    if (drop || picked.candidates.length === 0) {
      const dropReason = drop?.reason ?? 'not_picked';
      await log('pick_candidates', `dropped ${dropReason}`);
      return fail(`dropped:${dropReason}`);
    }
    const candidate = picked.candidates[0];
    reportedVersion = candidate.reportedVersion;
    await log('pick_candidates', `${reportedVersion} from ${candidate.versionSource}`);
  }
  const latestVersion = npm.latest;
  const versions = [...new Set([reportedVersion, latestVersion])];

  const dirs = {};
  for (const version of versions) {
    const installed = await tools.installVersion({ version, cacheDir });
    await log('install', `${version} ${installed.outcome}`);
    if (installed.outcome !== 'installed' && installed.outcome !== 'cached') return fail(`install_failed:${version}`);
    dirs[version] = installed.dir;
  }

  const runs = {};
  for (const version of versions) {
    const run = await tools.runRepro({ testFile: testPath, versionDir: dirs[version], expectedVersion: version, tz });
    await log('run_repro', `${version} ${run.outcome} ${run.reason} tz ${run.tz} offset ${run.tzOffsetMinutes}`);
    runs[version] = run;
  }
  const reported = runs[reportedVersion];
  const latest = runs[latestVersion];

  const plugin = tools.checkFormatPlugin(source);
  const values = tools.checkTest({ issueText: `${title}\n${body}`, assertions: latest.assertions, source });
  const reasons = [...plugin.reasons, ...values.reasons];
  const check = { ok: reasons.length === 0, reasons };
  const notFound = values.notFound?.length ?? 0;
  await log('check_test', check.ok ? `ok${notFound > 0 ? `, ${notFound} not in the issue` : ''}` : reasons.join(','));

  let verdict = null;
  let reason;
  if (check.ok) {
    const decided = tools.decideVerdict({ reported, latest, fixVersion, duplicateOf: null, attempt, maxAttempts: 2 });
    if (decided.final) {
      verdict = decided.verdict;
      reason = decided.reason;
    } else {
      reason = `retry:${decided.reason}`;
    }
  } else {
    reason = `check_test:${check.reasons.join(',')}`;
  }
  await log('verdict', `${verdict ?? 'retry'} ${reason}`);

  await mkdir(proofsDir, { recursive: true });
  const proofFile = `proofs/${issue}.test.cjs`;
  const proofPath = path.join(proofsDir, `${issue}.test.cjs`);
  if (path.resolve(proofPath) !== testPath) await copyFile(testPath, proofPath);

  const record = await tools.writeRecord({
    dir: nightLedgerDir(ledgerDir, MANUAL_LEDGER),
    now,
    record: {
      issue, title, verdict, reason, proofFile, tz,
      versions: { reported: reportedVersion, latest: latestVersion, fix: fixVersion },
      runs: versions.map((version) => runSummary(runs[version], version)),
      costUsd: 0,
    },
  });
  await log('ledger', 'written');
  print(`#${issue} ${verdict ?? 'no verdict'} (${reason})`);
  return { exitCode: verdict ? 0 : 1, reason, verdict, record };
}

if (isEntryPoint(import.meta.url)) {
  const parsed = parseRecordArgs(process.argv.slice(2));
  if (parsed.ok) {
    const result = await recordIssue({ ...parsed.options, token: process.env.GITHUB_TOKEN });
    process.exitCode = result.exitCode;
  } else {
    console.error(`usage: npm run record -- <issue> <testFile> [--tz <zone>] [--version x.y.z] [--fix x.y.z] [--attempt n]\n${parsed.error}`);
    process.exitCode = 2;
  }
}
