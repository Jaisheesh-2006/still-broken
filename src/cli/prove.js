import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { checkProofSource } from '../tools/check_test.js';
import { installVersion, npmVersions } from '../tools/install_version.js';
import { readRecord } from '../tools/ledger.js';
import { runRepro } from '../tools/run_repro.js';
import { decideVerdict } from '../tools/verdict.js';
import { isEntryPoint, parseIssueNumber, projectDirs } from './common.js';

const REAL_TOOLS = { checkProofSource, readRecord, npmVersions, installVersion, runRepro, decideVerdict };

/**
 * Parses `npm run prove -- <issue>`. Pure.
 * @param {string[]} argv
 * @returns {{ ok: true, options: { issue: number } } | { ok: false, error: string }}
 *   ok false when there is not exactly one argument, or it is not a positive integer written in digits.
 * @example parseProveArgs(['929']) // → { ok: true, options: { issue: 929 } }
 */
export function parseProveArgs(argv) {
  if (argv.length !== 1) return { ok: false, error: 'expected exactly one argument: <issue>' };
  const issue = parseIssueNumber(argv[0]);
  if (issue === null) return { ok: false, error: 'issue must be a positive integer' };
  return { ok: true, options: { issue } };
}

/** Which versions to run, in order, without repeats. */
function versionsToRun(record, latest) {
  const { reported, fix } = record.versions;
  const list = [reported, latest];
  if (record.verdict === 'already_fixed' && fix) list.push(fix);
  return [...new Set(list)];
}

/**
 * For judges: reruns an issue's saved proof on the reported version and on today's latest, and checks the verdict.
 * No model, no Tirion, no keys.
 * @param {object} input
 * @param {number} input.issue
 * @param {string} [input.root=process.cwd()]   ledger `<root>/runs/ledger`, cache `<root>/.cache`.
 * @param {typeof fetch} [input.fetch=globalThis.fetch]
 * @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.tools]  checkProofSource, readRecord, npmVersions, installVersion, runRepro, decideVerdict; missing ones are real.
 * @returns {Promise<{ exitCode: 0|1|2, reason: string, verdict: string|null, recorded: string|null, match: boolean }>}
 *
 * Steps:
 *   1. No ledger record → exitCode 2, reason 'no_record'.
 *   2. record.verdict null → 2 'no_verdict'; the proof is the file at path.resolve(root, record.proofFile), whatever
 *      folder it names: 'runs/proofs/<nightId>/<issue>.test.cjs' (written by a night's Clerk) and
 *      'proofs/<issue>.test.cjs' (older records and `npm run record`) both work; proofFile null or missing on disk → 2
 *      'no_proof';
 *      checkProofSource(<the proof file's text>) not ok → 2 'unsafe_proof:<its reasons joined by ,>', with nothing
 *      installed or run (npmVersions, installVersion, runRepro and decideVerdict not called);
 *      versions.reported null → 2 'no_reported_version'.
 *   3. latest = npmVersions(...).latest; rejects → 2 'npm_unavailable'.
 *   4. Runs versions.reported, then latest (once when equal), then versions.fix for an 'already_fixed' record when set
 *      and different. Each is installed first; not installed/cached → 2 'install_failed:<version>'.
 *   5. verdict = decideVerdict({ reported, latest, fixVersion: versions.fix, duplicateOf, attempt: 2, maxAttempts: 2 }).verdict.
 *   6. match = verdict === record.verdict and, for 'already_fixed', the fix-version run (if run) passed; a failing fix
 *      run gives reason 'fix_version_fails'; else 'match' or 'mismatch'. exitCode 0 on match, else 1.
 * Prints '#<issue> <title>', one '<version padded to 8>  <outcome padded to 16>  TZ <tz> (offset <n>)' line per run, then
 * 'verdict <v>, recorded <r>: MATCH' or ': MISMATCH'. For exitCode 2, one line 'error: <reason>'.
 * @example (record 929 still_broken, reported 1.8.28, latest 1.11.19, both runs failed_assertion)
 *   // prints '#929 customParseFormat strict mode bug', '1.8.28    failed_assertion  TZ Europe/London (offset 0)',
 *   //   '1.11.19   failed_assertion  TZ Europe/London (offset 0)', 'verdict still_broken, recorded still_broken: MATCH'
 *   // → { exitCode: 0, reason: 'match', verdict: 'still_broken', recorded: 'still_broken', match: true }
 */
export async function proveIssue(input) {
  const { issue, root = process.cwd(), fetch = globalThis.fetch, now = Date.now, print = console.log } = input;
  const tools = { ...REAL_TOOLS, ...input.tools };
  const { ledgerDir, cacheDir } = projectDirs(root);
  let recorded = null;
  const fail = (reason) => {
    print(`error: ${reason}`);
    return { exitCode: 2, reason, verdict: null, recorded, match: false };
  };

  const record = await tools.readRecord({ dir: ledgerDir, issue });
  if (!record) return fail('no_record');
  recorded = record.verdict ?? null;
  if (record.verdict === null || record.verdict === undefined) return fail('no_verdict');
  const proofPath = record.proofFile ? path.resolve(root, record.proofFile) : null;
  if (!proofPath || !existsSync(proofPath)) return fail('no_proof');
  const screen = tools.checkProofSource(await readFile(proofPath, 'utf8'));
  if (!screen.ok) return fail(`unsafe_proof:${screen.reasons.join(',')}`);
  if (!record.versions?.reported) return fail('no_reported_version');

  let latest;
  try {
    ({ latest } = await tools.npmVersions({ fetch, cacheDir, now }));
  } catch {
    return fail('npm_unavailable');
  }

  const runs = {};
  for (const version of versionsToRun(record, latest)) {
    const installed = await tools.installVersion({ version, cacheDir });
    if (installed.outcome !== 'installed' && installed.outcome !== 'cached') return fail(`install_failed:${version}`);
    runs[version] = await tools.runRepro({
      testFile: proofPath, versionDir: installed.dir, expectedVersion: version, tz: record.tz ?? 'UTC',
    });
  }

  const { fix } = record.versions;
  const { verdict } = tools.decideVerdict({
    reported: runs[record.versions.reported], latest: runs[latest], fixVersion: fix ?? null,
    duplicateOf: record.duplicateOf ?? null, attempt: 2, maxAttempts: 2,
  });
  const fixRun = record.verdict === 'already_fixed' && fix ? runs[fix] : null;
  const fixFails = fixRun !== null && fixRun.outcome !== 'passed';
  const match = verdict === record.verdict && !fixFails;
  let reason = match ? 'match' : 'mismatch';
  if (fixFails) reason = 'fix_version_fails';

  print(`#${issue} ${record.title ?? ''}`.trimEnd());
  for (const [version, run] of Object.entries(runs)) {
    print(`${version.padEnd(8)}  ${run.outcome.padEnd(16)}  TZ ${run.tz} (offset ${run.tzOffsetMinutes})`);
  }
  print(`verdict ${verdict}, recorded ${record.verdict}: ${match ? 'MATCH' : 'MISMATCH'}`);
  return { exitCode: match ? 0 : 1, reason, verdict, recorded, match };
}

if (isEntryPoint(import.meta.url)) {
  const parsed = parseProveArgs(process.argv.slice(2));
  if (parsed.ok) {
    process.exitCode = (await proveIssue(parsed.options)).exitCode;
  } else {
    console.error(`usage: npm run prove -- <issue>\n${parsed.error}`);
    process.exitCode = 2;
  }
}
