import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_VERSION, buildDayjs } from './build_dayjs.js';
import { renameWithRetry } from './rename_retry.js';
import { runRepro } from './run_repro.js';
import { isVersion } from './versions.js';
import { defaultRun } from './worktree.js';

/** The script `git bisect run` starts for every commit. */
export const BISECT_SCRIPT = fileURLToPath(new URL('../cli/bisect_step.js', import.meta.url));

/** What one commit can be: the proof fails on it ('broken'), passes ('fixed'), or can't be run there ('untestable'). */
export const COMMIT_OUTCOMES = Object.freeze(['broken', 'fixed', 'untestable']);

/** What bisect_step prints when it stops the bisect at a cap; git passes it through. */
export const CAP_MARKERS = Object.freeze({ steps: 'bisect_step: step cap reached', time: 'bisect_step: time cap reached' });

const SHA = /^[0-9a-f]{40}$/;

async function readProgress(file) {
  try {
    const data = JSON.parse(await readFile(file, 'utf8'));
    const saved = data?.saved !== null && typeof data?.saved === 'object' ? data.saved : {};
    return Object.fromEntries(Object.entries(saved).filter(([sha, outcome]) => SHA.test(sha) && COMMIT_OUTCOMES.includes(outcome)));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}

async function writeProgress(file, saved) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify({ saved }, null, 2)}\n`, 'utf8');
    await renameWithRetry(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

/**
 * Where one bisect keeps its progress: `<cacheDir>/bisect/issue-<n>-<first 12 hex of the proof's sha256>-<zone, every character
 * other than a letter, digit or '-' as '_'>.json`, so another proof or zone starts afresh. Pure.
 * @param {string} cacheDir  @param {number} issue  @param {string} proofText  @param {string} tz
 * @returns {string}
 * @example bisectProgressFile('C:\\c', 1272, 'x', 'America/New_York')  // → 'C:\\c\\bisect\\issue-1272-2d711642b726-America_New_York.json'
 */
export function bisectProgressFile(cacheDir, issue, proofText, tz) {
  const hash = createHash('sha256').update(proofText, 'utf8').digest('hex').slice(0, 12);
  return path.join(cacheDir, 'bisect', `issue-${issue}-${hash}-${String(tz).replace(/[^A-Za-z0-9-]/g, '_')}.json`);
}

/**
 * Runs the proof on the commit checked out in `worktree`, and saves the outcome, so no commit is tested twice.
 * @param {object} input
 * @param {string} input.worktree  Absolute: a checkout of the commit.  @param {string} input.sha  Its commit.
 * @param {string} input.proofFile  Absolute.  @param {string} input.tz  IANA zone.
 * @param {string} input.cacheDir  @param {string} input.forkDir  @param {string} input.progressFile  Absolute.
 * @param {typeof buildDayjs} [input.build]  @param {typeof runRepro} [input.repro]
 * @returns {Promise<{ outcome: 'broken'|'fixed'|'untestable', detail: string, saved: boolean }>}
 *   A saved outcome of this sha → it, detail 'saved', saved true; nothing is built. Otherwise buildDayjs, then runRepro on the
 *   build (expectedVersion BUILD_VERSION, tz): 'failed_assertion' → 'broken', 'passed' → 'fixed', 'crashed' → 'untestable' with
 *   detail '<run outcome>:<run reason>'; a failed build → 'untestable' with its reason. The outcome is then added to
 *   progressFile ({ saved: { <sha>: <outcome> } }, written through a rename).
 * @example await testCommit({ worktree, sha, proofFile, tz: 'UTC', cacheDir, forkDir, progressFile })  // → { outcome: 'fixed', detail: 'passed:all_passed', saved: false }
 */
export async function testCommit(input) {
  const { worktree, sha, proofFile, tz, cacheDir, forkDir, progressFile, build = buildDayjs, repro = runRepro } = input ?? {};
  const saved = await readProgress(progressFile);
  if (saved[sha]) return { outcome: saved[sha], detail: 'saved', saved: true };
  const built = await build({ sourceDir: worktree, sha, cacheDir, forkDir });
  let outcome = 'untestable';
  let detail = String(built.reason);
  if (built.outcome !== 'failed') {
    const run = await repro({ testFile: proofFile, versionDir: built.dir, expectedVersion: BUILD_VERSION, tz });
    detail = `${run.outcome}:${run.reason}`;
    if (run.outcome === 'failed_assertion') outcome = 'broken';
    if (run.outcome === 'passed') outcome = 'fixed';
  }
  await writeProgress(progressFile, { ...saved, [sha]: outcome });
  return { outcome, detail, saved: false };
}

const EXIT_CODES = Object.freeze({ broken: 0, fixed: 1, untestable: 125 });
/** An exit code of 128 or more makes `git bisect run` stop at once. */
const STOP_BISECT = 255;

/**
 * One step of `git bisect run` (src/cli/bisect_step.js): tests the commit checked out in the current folder.
 * @param {object} input
 * @param {string[]} input.argv  In any order: --fork, --proof, --tz, --cache, --progress <value>, --max-commits <n>,
 *   --deadline <epoch ms>; all required.
 * @param {string} input.cwd  The worktree git checked the commit out in.
 * @param {() => number} [input.now=Date.now]  @param {(line: string) => void} [input.print=console.log]
 * @param {typeof defaultRun} [input.run=defaultRun]  Runs git.  @param {typeof testCommit} [input.test=testCommit]
 * @returns {Promise<{ exitCode: 0|1|125|255 }>}  git's meaning: 0 the old state (the proof still fails: 'broken'), 1 the new state
 *   ('fixed'), 125 skip this commit ('untestable'), 255 stop the bisect. 255 for: bad arguments ('bisect_step: bad arguments'),
 *   HEAD that can't be read ('bisect_step: no HEAD'), and, for a commit without a saved outcome, a passed deadline
 *   (CAP_MARKERS.time) or progress already holding max-commits outcomes (CAP_MARKERS.steps). Prints
 *   'bisect_step: <first 10 of the sha> <outcome> <detail>' for a tested commit.
 */
export async function runBisectStep(input) {
  const { argv, cwd, now = Date.now, print = console.log, run = defaultRun, test = testCommit } = input ?? {};
  const stop = (line) => {
    print(line);
    return { exitCode: STOP_BISECT };
  };
  const args = {};
  for (let i = 0; i < argv.length; i += 2) args[argv[i]] = argv[i + 1];
  const [forkDir, proofFile, tz, cacheDir, progressFile] = ['--fork', '--proof', '--tz', '--cache', '--progress'].map((k) => args[k]);
  const maxCommits = Number(args['--max-commits']);
  const deadline = Number(args['--deadline']);
  if ([forkDir, proofFile, tz, cacheDir, progressFile].some((v) => typeof v !== 'string' || v === '')
    || !Number.isInteger(maxCommits) || maxCommits <= 0 || !Number.isFinite(deadline)) return stop('bisect_step: bad arguments');
  const head = await run('git', ['rev-parse', 'HEAD'], { cwd });
  const sha = String(head.stdout ?? '').trim();
  if (head.code !== 0 || !SHA.test(sha)) return stop('bisect_step: no HEAD');
  const saved = await readProgress(progressFile);
  if (!saved[sha]) {
    if (now() >= deadline) return stop(CAP_MARKERS.time);
    if (Object.keys(saved).length >= maxCommits) return stop(CAP_MARKERS.steps);
  }
  const { outcome, detail } = await test({ worktree: cwd, sha, proofFile, tz, cacheDir, forkDir, progressFile });
  print(`bisect_step: ${sha.slice(0, 10)} ${outcome} ${detail}`);
  return { exitCode: EXIT_CODES[outcome] };
}

function checkInput(input) {
  const { worktree, forkDir, proofFile, cacheDir, lastBad, firstGood, issue, tz, maxCommits, timeoutMs } = input;
  for (const [name, value] of Object.entries({ worktree, forkDir, proofFile, cacheDir })) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw new TypeError(`${name} must be an absolute path`);
  }
  if (!isVersion(lastBad) || !isVersion(firstGood)) throw new TypeError('lastBad and firstGood must be x.y.z versions');
  if (!Number.isInteger(issue) || issue <= 0) throw new TypeError('issue must be a positive integer');
  if (typeof tz !== 'string' || tz === '') throw new TypeError('tz must be a non-empty string');
  for (const [name, value] of Object.entries({ maxCommits, timeoutMs })) {
    if (!Number.isInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`);
  }
}

/**
 * Finds the commit that fixed a bug, with `git bisect run` between the last failing and the first passing version. DESTRUCTIVE
 * for `worktree` only (it checks commits out there); nothing is committed, and the fork's branches don't move.
 *
 * Order (git runs in worktree):
 *   1. The two release commits: `git rev-parse --verify v<version>^{commit}`. Missing → 'version_level' 'no_tag:v<version>'.
 *   2. `git merge-base --is-ancestor <bad> <good>`: not 0 → 'version_level' 'not_ancestor'.
 *   3. Both ends are checked out (`git checkout --detach --force <sha>`) and tested (testCommit) before anything is trusted: the
 *      last failing one must be 'broken' and the first passing one 'fixed', else 'version_level' 'ends_differ:v<version> <outcome>'.
 *   4. `git bisect reset` (a leftover of a crash), `git bisect start --term-old=broken --term-new=fixed <good> <bad>`, then
 *      `git bisect run <nodeExe> BISECT_SCRIPT ...`, one bisect_step per commit, and `git bisect reset` again at the end, always.
 *   5. When `git bisect run` exits 0, the commit is read before that last reset with `git rev-parse --verify refs/bisect/fixed`,
 *      the ref where git keeps the earliest commit known to be fixed. It counts only when that exits 0, prints a full 40-hex SHA,
 *      and that commit's saved outcome is 'fixed' → 'found'. git's sentence naming the commit is never read: its wording changes
 *      between versions (Git 2.56 quotes the term: "is the first 'fixed' commit").
 *   Otherwise 'version_level' with 'step_cap' or 'time_cap' (a cap was reached), 'untestable_commits' (git exit code 2: only
 *   commits that can't be built or run are left), or 'bisect_failed:<exit code>' ('bisect_failed:0' when step 5 refuses the ref).
 * Restart-safe: every commit's outcome is saved (bisectProgressFile) before git moves on, so a rerun starts the bisect again and
 * walks through the saved outcomes without building them.
 *
 * @param {object} input
 * @param {number} input.issue  @param {string} input.worktree  Absolute: a linked, throwaway worktree of the fork.
 * @param {string} input.forkDir  @param {string} input.cacheDir  @param {string} input.proofFile  Absolute.
 * @param {string} input.tz  The record's zone.
 * @param {string} input.lastBad  The last published version where the proof fails.
 * @param {string} input.firstGood  The first one where it passes.
 * @param {number} [input.maxCommits=20]  The most commits tested for this issue, both ends and earlier runs included.
 * @param {number} [input.timeoutMs=1200000]  No new commit is tested after this long (20 minutes).
 * @param {() => number} [input.now=Date.now]  @param {typeof defaultRun} [input.run=defaultRun]
 * @param {string} [input.nodeExe=process.execPath]  @param {typeof testCommit} [input.test=testCommit]  Tests the two ends.
 * @returns {Promise<{ outcome: 'found'|'version_level', commit: string|null, reason: string|null, tested: number, summary: string }>}
 *   Plain JSON. commit: the fixing commit, 40 hex characters, for 'found'. tested: commits with a saved outcome afterwards.
 *   summary: 'found <first 10 of commit> (<tested> commits tested)' or 'version_level <reason>'.
 * @throws {TypeError} for bad input (a path that is not absolute, a version that is not x.y.z, a bad issue, tz or cap).
 * @throws {Error} 'git_failed:<checkout|start>:<stderr, at most 200 characters>'.
 * @example await bisectCommit({ issue: 1272, worktree, forkDir, cacheDir, proofFile, tz: 'America/New_York', lastBad: '1.10.4', firstGood: '1.10.5' })
 *   // → { outcome: 'found', commit: '<40 hex>', reason: null, tested: 7, summary: 'found 1a2b3c4d5e (7 commits tested)' }
 */
export async function bisectCommit(input) {
  const {
    maxCommits = 20, timeoutMs = 1_200_000, now = Date.now, run = defaultRun, nodeExe = process.execPath, test = testCommit, ...rest
  } = input ?? {};
  checkInput({ ...rest, maxCommits, timeoutMs });
  const { issue, worktree, forkDir, cacheDir, proofFile, tz, lastBad, firstGood } = rest;
  const deadline = now() + timeoutMs;
  const progressFile = bisectProgressFile(cacheDir, issue, await readFile(proofFile, 'utf8'), tz);
  const git = (args, options = {}) => run('git', args, { cwd: worktree, ...options });
  const must = async (step, args) => {
    const result = await git(args);
    if (result.code !== 0) throw new Error(`git_failed:${step}:${String(result.stderr ?? '').trim().slice(0, 200)}`);
  };
  const done = async (commit, reason) => {
    const tested = Object.keys(await readProgress(progressFile)).length;
    const summary = commit ? `found ${commit.slice(0, 10)} (${tested} commits tested)` : `version_level ${reason}`;
    return { outcome: commit ? 'found' : 'version_level', commit, reason, tested, summary };
  };

  /** The commit a finished bisect ended on, or null when its ref is missing or was not saved as fixed. */
  const firstFixed = async () => {
    const ref = await git(['rev-parse', '--verify', 'refs/bisect/fixed']);
    const sha = String(ref.stdout ?? '').trim();
    if (ref.code !== 0 || !SHA.test(sha)) return null;
    return (await readProgress(progressFile))[sha] === 'fixed' ? sha : null;
  };

  const ends = [];
  for (const [version, wanted] of [[lastBad, 'broken'], [firstGood, 'fixed']]) {
    const found = await git(['rev-parse', '--verify', `v${version}^{commit}`]);
    const sha = String(found.stdout ?? '').trim();
    if (found.code !== 0 || !SHA.test(sha)) return done(null, `no_tag:v${version}`);
    ends.push({ version, wanted, sha });
  }
  const [bad, good] = ends;
  if ((await git(['merge-base', '--is-ancestor', bad.sha, good.sha])).code !== 0) return done(null, 'not_ancestor');
  for (const { version, wanted, sha } of ends) {
    await must('checkout', ['checkout', '--detach', '--force', sha]);
    const { outcome } = await test({ worktree, sha, proofFile, tz, cacheDir, forkDir, progressFile });
    if (outcome !== wanted) return done(null, `ends_differ:v${version} ${outcome}`);
  }
  try {
    await git(['bisect', 'reset']);
    await must('start', ['bisect', 'start', '--term-old=broken', '--term-new=fixed', good.sha, bad.sha]);
    const ran = await git([
      'bisect', 'run', nodeExe, BISECT_SCRIPT, '--fork', forkDir, '--proof', proofFile, '--tz', tz, '--cache', cacheDir,
      '--progress', progressFile, '--max-commits', String(maxCommits), '--deadline', String(deadline),
    ], { timeout: timeoutMs + 300_000 });
    const commit = ran.code === 0 ? await firstFixed() : null;
    if (commit) return done(commit, null);
    const output = `${ran.stdout ?? ''}\n${ran.stderr ?? ''}`;
    if (output.includes(CAP_MARKERS.steps)) return done(null, 'step_cap');
    if (output.includes(CAP_MARKERS.time)) return done(null, 'time_cap');
    return done(null, ran.code === 2 ? 'untestable_commits' : `bisect_failed:${ran.code}`);
  } finally {
    await git(['bisect', 'reset']);
  }
}
