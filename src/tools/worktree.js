import { execFile as execFileCallback } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This project's root (two levels above src/tools/). Git must never run inside it. */
export const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The default workRoot: the project's gitignored `.cache/work/` folder, the only allowed place inside the project. */
export const DEFAULT_WORK_ROOT = path.join(PROJECT_ROOT, '.cache', 'work');

const ENV_KEYS = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'USERPROFILE', 'HOME',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
];
const DEFAULT_TIMEOUT_MS = 120000;

/** Copies only the keys a git/pwsh/taskkill child needs (no tokens, no secrets). */
export function minimalEnv(source = process.env) {
  const env = {};
  for (const key of ENV_KEYS) {
    if (typeof source[key] === 'string') env[key] = source[key];
  }
  return env;
}

/**
 * The real process runner used when no `run` is injected. Starts `file` with an argument array (never a shell).
 * @param {string} file     Executable, e.g. 'git', 'pwsh', 'taskkill'.
 * @param {string[]} args   Argument array.
 * @param {object} [options] Passed to child_process.execFile, except `input`. Defaults added: env = minimalEnv(process.env),
 *   windowsHide true, timeout 120000 ms, maxBuffer 64 MiB.
 * @param {string} [options.input]  Written to the child's stdin as UTF-8, which is then closed (so a program that reads stdin
 *   to its end, such as `eslint --stdin`, gets the text and goes on). Without it, stdin is left as execFile opens it. A child
 *   that exits before reading it all is not an error (EPIPE on stdin is ignored).
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string }>}
 *   Resolves for every exit, including non-zero exits (code = the exit code) and timeouts/signals (code = null).
 * @throws {TypeError} (rejects, starts nothing) when options.input is given and is not a string ('options.input must be a
 *   string').
 * @throws {Error} (rejects) only when the process could not be started at all (e.g. ENOENT: executable or cwd missing).
 * @example await defaultRun(process.execPath, ['-e', "process.stdin.pipe(process.stdout)"], { input: 'hi' })  // → { code: 0, stdout: 'hi', stderr: '' }
 * @example await defaultRun('git', ['status', '--porcelain'], { cwd: 'C:\\work\\issue-929' })  // → { code: 0, stdout: '', stderr: '' }
 * @example await defaultRun('git', ['rev-parse', 'nope'], { cwd })  // → { code: 128, stdout: 'nope\n', stderr: 'fatal: ...' }
 */
export function defaultRun(file, args, options = {}) {
  const { input, ...rest } = options;
  if (input !== undefined && typeof input !== 'string') return Promise.reject(new TypeError('options.input must be a string'));
  const opts = {
    env: minimalEnv(process.env), windowsHide: true, timeout: DEFAULT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
    ...rest,
  };
  return new Promise((resolve, reject) => {
    const child = execFileCallback(file, args, opts, (error, stdout, stderr) => {
      const out = String(stdout ?? '');
      const err = String(stderr ?? '');
      if (!error) return resolve({ code: 0, stdout: out, stderr: err });
      if (typeof error.code === 'number') return resolve({ code: error.code, stdout: out, stderr: err });
      if (error.killed || error.signal) return resolve({ code: null, stdout: out, stderr: err || String(error.signal ?? 'killed') });
      return reject(error);
    });
    if (input !== undefined) {
      child.stdin?.on('error', () => {});
      child.stdin?.end(input, 'utf8');
    }
  });
}

function samePath(a, b) {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** child is parent or below it. Outside means rel is '..', starts with '..' plus a separator, or is absolute. */
function isInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../'));
}

/** Throws unless p is a non-empty string outside this project (or under its .cache/work/). Returns the resolved path. */
function guardPath(p, label) {
  if (typeof p !== 'string' || p.trim() === '') throw new TypeError(`${label} must be a non-empty string`);
  const resolved = path.resolve(p);
  const lower = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const inProject = isInside(lower(resolved), lower(PROJECT_ROOT));
  const inWork = isInside(lower(resolved), lower(DEFAULT_WORK_ROOT));
  if (inProject && !inWork) throw new Error(`${label} resolves inside this project (${resolved}); only .cache/work/ is allowed`);
  return resolved;
}

function guardIssue(issue) {
  if (!Number.isSafeInteger(issue) || issue <= 0) throw new TypeError('issue must be a positive integer');
}

function guardRun(run) {
  if (typeof run !== 'function') throw new TypeError('run must be a function');
}

function gitFailure(step, result) {
  return { step, code: result.code, stderr: String(result.stderr ?? '').trim().slice(0, 2000) };
}

/** Paths listed by `git worktree list --porcelain` (git prints forward slashes on Windows). */
function parseWorktreeList(stdout) {
  const paths = [];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (line.startsWith('worktree ')) paths.push(path.resolve(line.slice('worktree '.length)));
  }
  return paths;
}

async function git(run, args, cwd) {
  const result = await run('git', args, { cwd, env: minimalEnv(process.env), windowsHide: true, timeout: DEFAULT_TIMEOUT_MS });
  if (result === null || typeof result !== 'object') throw new Error('run must resolve to { code, stdout, stderr }');
  return result;
}

/**
 * DESTRUCTIVE (risk: medium): creates, or deletes and recreates, a throwaway git worktree of the dayjs fork clone.
 * Creates `<workRoot>/issue-<issue>` as a detached git worktree of `forkDir` at `ref`, or reuses it. Safe to rerun.
 * @param {object} input
 * @param {string} input.forkDir     The fork clone (main checkout). Must exist. Never inside this project.
 * @param {string} [input.workRoot=DEFAULT_WORK_ROOT]  Parent folder of worktrees (created if missing). Default: this
 *   project's gitignored `.cache/work/`. Must not be inside this project except under `.cache/work/`.
 * @param {number} input.issue       Positive integer issue number.
 * @param {string} [input.ref='dev'] Branch, tag or commit to check out (detached). Must not start with '-'.
 * @param {(file: string, args: string[], options: object) => Promise<{code: number|null, stdout: string, stderr: string}>}
 *   [input.run=defaultRun]  Process runner; resolves for every exit code. All calls are `run('git', [...], { cwd, env, ... })`
 *   with env = minimalEnv(process.env).
 * @returns {Promise<
 *   { outcome: 'reused'|'created'|'recreated', dir: string, ref: string } |
 *   { outcome: 'failed', dir: string, ref: string, reason: 'git_failed', step: string, code: number|null, stderr: string }>}
 *   dir is the resolved absolute path `<workRoot>/issue-<issue>`.
 * Rules (git calls in order):
 * 1. `git worktree list --porcelain` in forkDir. Non-zero → failed, step 'list'.
 * 2. If dir exists on disk AND is listed AND `git rev-parse --show-toplevel` in dir prints dir → 'reused'
 *    (no checkout: the worktree is left at whatever commit it is on; use resetWorktree before reusing its contents).
 * 3. Otherwise, if dir exists on disk (a leftover folder that is not a valid worktree) it is deleted, and the outcome
 *    on success is 'recreated'; if it did not exist the outcome is 'created'.
 * 4. `git worktree prune` in forkDir (drops a registration whose folder was deleted, e.g. after a crash). Non-zero →
 *    failed, step 'prune'.
 * 5. `git worktree add --detach --force <dir> <ref>` in forkDir. Non-zero (e.g. unknown ref) → failed, step 'add'.
 * @throws {TypeError} issue not a positive integer; forkDir/workRoot/ref not a non-empty string; ref starts with '-';
 *   run not a function.
 * @throws {Error} forkDir, workRoot or dir resolves inside this project (outside `.cache/work/`; only a path above or beside the project is outside, so a folder named like '..cache' inside it is inside); forkDir does not exist;
 *   run resolves to a non-object.
 * @example await prepareWorktree({ forkDir: 'C:\\clones\\dayjs-nightshift', workRoot: 'C:\\tmp\\work', issue: 929 })
 *   // → { outcome: 'created', dir: 'C:\\tmp\\work\\issue-929', ref: 'dev' }
 * @example // the same call again → { outcome: 'reused', dir: 'C:\\tmp\\work\\issue-929', ref: 'dev' }
 * @example await prepareWorktree({ forkDir, workRoot, issue: 929, ref: 'no-such-ref' })
 *   // → { outcome: 'failed', reason: 'git_failed', step: 'add', code: 128, stderr: "fatal: invalid reference: no-such-ref", ... }
 */
export async function prepareWorktree(input) {
  const { forkDir, workRoot = DEFAULT_WORK_ROOT, issue, ref = 'dev', run = defaultRun } = input ?? {};
  guardIssue(issue);
  guardRun(run);
  if (typeof ref !== 'string' || ref.trim() === '') throw new TypeError('ref must be a non-empty string');
  if (ref.startsWith('-')) throw new TypeError('ref must not start with "-"');
  const fork = guardPath(forkDir, 'forkDir');
  const root = guardPath(workRoot, 'workRoot');
  const dir = guardPath(path.join(root, `issue-${issue}`), 'dir');
  if (!existsSync(fork)) throw new Error(`forkDir does not exist: ${fork}`);

  const list = await git(run, ['worktree', 'list', '--porcelain'], fork);
  if (list.code !== 0) return { outcome: 'failed', dir, ref, reason: 'git_failed', ...gitFailure('list', list) };
  const registered = parseWorktreeList(list.stdout).some((p) => samePath(p, dir));

  const exists = existsSync(dir);
  if (exists && registered) {
    const top = await git(run, ['rev-parse', '--show-toplevel'], dir);
    if (top.code === 0 && samePath(String(top.stdout).trim(), dir)) return { outcome: 'reused', dir, ref };
  }
  if (exists) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  await mkdir(root, { recursive: true });

  const prune = await git(run, ['worktree', 'prune'], fork);
  if (prune.code !== 0) return { outcome: 'failed', dir, ref, reason: 'git_failed', ...gitFailure('prune', prune) };
  const add = await git(run, ['worktree', 'add', '--detach', '--force', dir, ref], fork);
  if (add.code !== 0) return { outcome: 'failed', dir, ref, reason: 'git_failed', ...gitFailure('add', add) };
  return { outcome: exists ? 'recreated' : 'created', dir, ref };
}

/**
 * DESTRUCTIVE (risk: medium): discards every change in a throwaway worktree, including untracked and ignored files
 * (e.g. node_modules installed inside it). Use before a retry.
 * @param {object} input
 * @param {string} input.dir   A linked worktree of the fork (made by prepareWorktree). Never inside this project
 *   except under `.cache/work/`.
 * @param {Function} [input.run=defaultRun]  As in prepareWorktree.
 * @returns {Promise<
 *   { outcome: 'clean', dir: string } |
 *   { outcome: 'dirty', dir: string, reason: 'absent' } |
 *   { outcome: 'dirty', dir: string, reason: 'git_failed', step: 'reset'|'clean'|'status', code: number|null, stderr: string } |
 *   { outcome: 'dirty', dir: string, reason: 'changes_left', changes: string[] }>}
 * Rules:
 * - dir missing on disk → 'dirty', reason 'absent', and run is NOT called (prepare it again).
 * - Safety check first: `git rev-parse --path-format=absolute --show-toplevel --git-dir --git-common-dir` in dir.
 *   It must succeed, the top level must be dir itself, and git-dir must differ from git-common-dir (a linked worktree,
 *   not the fork's main checkout); otherwise it throws.
 * - Then `git reset --hard`, `git clean -fdx`, `git status --porcelain`, each in dir; the first non-zero exit → 'dirty',
 *   reason 'git_failed' with that step. Non-empty status output → 'dirty', reason 'changes_left', changes = its
 *   non-empty lines. Empty status → 'clean'.
 * @throws {TypeError} dir not a non-empty string; run not a function.
 * @throws {Error} dir resolves inside this project (outside `.cache/work/`; only a path above or beside the project is outside, so a folder named like '..cache' inside it is inside); dir is not the top of a linked git worktree
 *   (e.g. a plain folder, a subfolder of a worktree, or the fork's main checkout); run resolves to a non-object.
 * @example await resetWorktree({ dir: 'C:\\tmp\\work\\issue-929' })  // → { outcome: 'clean', dir: 'C:\\tmp\\work\\issue-929' }
 * @example await resetWorktree({ dir: 'C:\\tmp\\work\\issue-1' })  // folder gone → { outcome: 'dirty', dir, reason: 'absent' }
 * @example // a file locked by a leftover process → { outcome: 'dirty', reason: 'changes_left', changes: ['?? locked.txt'], dir }
 */
export async function resetWorktree(input) {
  const { dir, run = defaultRun } = input ?? {};
  guardRun(run);
  const target = guardPath(dir, 'dir');
  if (!existsSync(target)) return { outcome: 'dirty', dir: target, reason: 'absent' };

  const info = await git(run, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'], target);
  const [top, gitDir, commonDir] = String(info.stdout ?? '').split(/\r?\n/).map((s) => s.trim());
  if (info.code !== 0 || !top || !samePath(top, target)) throw new Error(`dir is not the top of a git worktree: ${target}`);
  if (!gitDir || !commonDir || samePath(gitDir, commonDir)) {
    throw new Error(`dir is a main checkout, not a linked worktree; refusing to reset: ${target}`);
  }

  for (const [step, args] of [['reset', ['reset', '--hard']], ['clean', ['clean', '-fdx']]]) {
    const result = await git(run, args, target);
    if (result.code !== 0) return { outcome: 'dirty', dir: target, reason: 'git_failed', ...gitFailure(step, result) };
  }
  const status = await git(run, ['status', '--porcelain'], target);
  if (status.code !== 0) return { outcome: 'dirty', dir: target, reason: 'git_failed', ...gitFailure('status', status) };
  const changes = String(status.stdout ?? '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (changes.length > 0) return { outcome: 'dirty', dir: target, reason: 'changes_left', changes };
  return { outcome: 'clean', dir: target };
}

/**
 * DESTRUCTIVE (risk: medium): deletes a throwaway worktree folder and its registration in the fork clone.
 * @param {object} input
 * @param {string} input.forkDir  The fork clone. Must exist. Never inside this project.
 * @param {string} input.dir      The worktree to remove. Never inside this project except under `.cache/work/`.
 * @param {Function} [input.run=defaultRun]  As in prepareWorktree.
 * @returns {Promise<
 *   { outcome: 'removed'|'absent', dir: string } |
 *   { outcome: 'failed', dir: string, reason: 'git_failed', step: 'remove'|'prune', code: number|null, stderr: string }>}
 * Rules:
 * - dir missing on disk → `git worktree prune` in forkDir, then 'absent' (a prune failure → 'failed', step 'prune').
 * - Otherwise `git worktree remove --force <dir>` in forkDir. Non-zero (e.g. dir is not a worktree of this fork, or a
 *   file is locked by a running process) → 'failed', step 'remove'; the folder is NOT deleted by other means.
 * - Then `git worktree prune` in forkDir; non-zero → 'failed', step 'prune'. Else 'removed'.
 * @throws {TypeError} forkDir/dir not a non-empty string; run not a function.
 * @throws {Error} forkDir or dir resolves inside this project (outside `.cache/work/`; only a path above or beside the project is outside, so a folder named like '..cache' inside it is inside); forkDir does not exist;
 *   run resolves to a non-object.
 * @example await removeWorktree({ forkDir, dir: 'C:\\tmp\\work\\issue-929' })  // → { outcome: 'removed', dir }
 * @example // again → { outcome: 'absent', dir: 'C:\\tmp\\work\\issue-929' }
 * @example // a plain folder → { outcome: 'failed', reason: 'git_failed', step: 'remove', code: 128, stderr: "fatal: '...' is not a working tree", dir }
 */
export async function removeWorktree(input) {
  const { forkDir, dir, run = defaultRun } = input ?? {};
  guardRun(run);
  const fork = guardPath(forkDir, 'forkDir');
  const target = guardPath(dir, 'dir');
  if (!existsSync(fork)) throw new Error(`forkDir does not exist: ${fork}`);

  const existed = existsSync(target);
  if (existed) {
    const remove = await git(run, ['worktree', 'remove', '--force', target], fork);
    if (remove.code !== 0) return { outcome: 'failed', dir: target, reason: 'git_failed', ...gitFailure('remove', remove) };
  }
  const prune = await git(run, ['worktree', 'prune'], fork);
  if (prune.code !== 0) return { outcome: 'failed', dir: target, reason: 'git_failed', ...gitFailure('prune', prune) };
  return { outcome: existed ? 'removed' : 'absent', dir: target };
}
