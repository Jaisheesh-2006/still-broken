import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { FORK_BASE, checkGithubInput, expectOk, expectShape, githubRequest } from './github_api.js';
import { isNightId } from './log.js';
import { defaultRun } from './worktree.js';

/** The two kinds of agent PR: a reproducing/regression test, or a fix. */
export const PR_KINDS = Object.freeze(['test', 'fix']);

const SHA = /^[0-9a-f]{40}$/;
const isSha = (v) => typeof v === 'string' && SHA.test(v);

function checkIssueKind(issue, kind) {
  if (!Number.isInteger(issue) || issue <= 0) throw new TypeError('issue must be a positive integer');
  if (!PR_KINDS.includes(kind)) throw new TypeError(`kind must be one of ${PR_KINDS.join(', ')}`);
}

/**
 * The fixed branch of one issue's PR of one kind in one night, so a rerun in the same night updates the same branch
 * and PR, and a later night never reuses an earlier night's (maybe merged) branch. Pure.
 * @param {number} issue  Positive integer.
 * @param {'test'|'fix'} kind
 * @param {string} nightId  As run_tirion's sessionIdFor: 1 to 64 ASCII letters, digits, '.', '_' and '-', starting
 *   with a letter or digit (log.js's isNightId).
 * @returns {string} `nightshift/<nightId>/issue-<issue>-<kind>`.
 * @throws {TypeError} for a bad issue or kind, or an invalid nightId ('invalid nightId: <value>').
 * @example prBranch(929, 'test', 'night-2026-12-21')  // → 'nightshift/night-2026-12-21/issue-929-test'
 * @example prBranch(929, 'test', 'a/b')  // throws TypeError('invalid nightId: a/b')
 */
export function prBranch(issue, kind, nightId) {
  checkIssueKind(issue, kind);
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  return `nightshift/${nightId}/issue-${issue}-${kind}`;
}

/**
 * The PR description. Pure. The upstream issue is named only inside a code span (`iamkun/dayjs#<n>`), never as a
 * link or a bare reference, because GitHub would otherwise add a cross-reference to the upstream issue's timeline
 * (AGENTS.md: nothing is posted to iamkun/dayjs). The audit chain's latest entry is written in, so GitHub's timestamp
 * on the PR witnesses the night log (a keyed chain can't be checked without the key).
 * @param {object} input
 * @param {number} input.issue  Positive integer.
 * @param {'test'|'fix'} input.kind
 * @param {string} input.summary  One line on what the PR holds (e.g. the Examiner's summary). Newlines become spaces.
 * @param {{ index: number, hash: string }|null} [input.chainHead=null]  The audit chain's latest entry.
 * @returns {string} Lines: '<Regression test|Fix> written by the Still Broken? night agents for `iamkun/dayjs#<n>`.',
 *   '', '<summary>', '', and either 'Audit chain: entry <index>, hash `<hash>`.' or 'Audit chain: not recorded.', then
 *   '', and for a fix 'A human reviews and merges this fix; agents never merge fixes.', for a test 'Merged by the
 *   agents only after CI and the SonarQube gate pass with no new issues.'
 * @throws {TypeError} for a bad issue, kind, summary (not a string) or chainHead (index not a non-negative integer or
 *   hash not a non-empty string).
 * @example buildPrBody({ issue: 929, kind: 'test', summary: 'reported failed_assertion, latest passed, fix 1.10.5', chainHead: { index: 41, hash: 'ab12' } })
 *   // → 'Regression test written by the Still Broken? night agents for `iamkun/dayjs#929`.\n\nreported failed_assertion, ...\n\nAudit chain: entry 41, hash `ab12`.\n\nMerged by ...'
 */
export function buildPrBody(input) {
  const { issue, kind, summary, chainHead = null } = input ?? {};
  checkIssueKind(issue, kind);
  if (typeof summary !== 'string') throw new TypeError('summary must be a string');
  if (chainHead !== null && (!Number.isInteger(chainHead?.index) || chainHead.index < 0
    || typeof chainHead.hash !== 'string' || chainHead.hash === '')) {
    throw new TypeError('chainHead must be null or { index, hash }');
  }
  const what = kind === 'test' ? 'Regression test' : 'Fix';
  return [
    `${what} written by the Still Broken? night agents for \`iamkun/dayjs#${issue}\`.`, '',
    summary.replace(/\s+/g, ' ').trim(), '',
    chainHead ? `Audit chain: entry ${chainHead.index}, hash \`${chainHead.hash}\`.` : 'Audit chain: not recorded.', '',
    kind === 'fix'
      ? 'A human reviews and merges this fix; agents never merge fixes.'
      : 'Merged by the agents only after CI and the SonarQube gate pass with no new issues.',
  ].join('\n');
}

function checkPaths(paths) {
  const ok = Array.isArray(paths) && paths.length > 0 && paths.every((p) => typeof p === 'string' && p !== ''
    && !p.startsWith('/') && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes('..'));
  if (!ok) throw new TypeError('paths must be a non-empty array of relative paths inside the worktree');
  return [...new Set(paths.map((p) => p.replaceAll('\\', '/')))];
}

async function scanSecrets({ run, tirionExe, worktree, paths }) {
  for (const rel of paths) {
    const result = await run(tirionExe, ['secrets', 'scan', path.join(worktree, rel), '--json', '--no-progress'], { cwd: worktree });
    if (result?.code !== 0) return { clean: false, file: rel, code: result?.code ?? null };
  }
  return { clean: true };
}

async function existingPrs(api, owner, branch) {
  const res = await githubRequest(api, 'GET', `/pulls?state=all&per_page=100&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  expectOk(res, 'pulls list');
  expectShape(Array.isArray(res.body), 'pulls list');
  return res.body.map((pr) => {
    expectShape(Number.isInteger(pr?.number) && typeof pr.html_url === 'string' && typeof pr.state === 'string'
      && isSha(pr.head?.sha), 'pull');
    return { number: pr.number, url: pr.html_url, state: pr.state, merged: Boolean(pr.merged_at), headSha: pr.head.sha };
  });
}

async function refSha(api, branch) {
  const res = await githubRequest(api, 'GET', `/git/ref/heads/${branch}`);
  if (res.status === 404) return null;
  expectOk(res, `ref ${branch}`);
  expectShape(isSha(res.body?.object?.sha), `ref ${branch}`);
  return res.body.object.sha;
}

async function commitOf(api, sha) {
  const res = await githubRequest(api, 'GET', `/git/commits/${sha}`);
  expectOk(res, `commit ${sha}`);
  expectShape(isSha(res.body?.tree?.sha) && Array.isArray(res.body.parents), `commit ${sha}`);
  return { tree: res.body.tree.sha, parents: res.body.parents.map((p) => p?.sha) };
}

/** Puts the files on the branch as one commit on top of base; reuses the branch's commit when it already matches. */
async function pushFiles({ api, branch, baseSha, files, message }) {
  const baseTree = (await commitOf(api, baseSha)).tree;
  const tree = await githubRequest(api, 'POST', '/git/trees', {
    base_tree: baseTree, tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
  });
  expectOk(tree, 'tree');
  expectShape(isSha(tree.body?.sha), 'tree');
  const current = await refSha(api, branch);
  if (current) {
    const head = await commitOf(api, current);
    if (head.tree === tree.body.sha && head.parents.length === 1 && head.parents[0] === baseSha) return current;
  }
  const commit = await githubRequest(api, 'POST', '/git/commits', { message, tree: tree.body.sha, parents: [baseSha] });
  expectOk(commit, 'new commit');
  expectShape(isSha(commit.body?.sha), 'new commit');
  const ref = current
    ? await githubRequest(api, 'PATCH', `/git/refs/heads/${branch}`, { sha: commit.body.sha, force: true })
    : await githubRequest(api, 'POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.body.sha });
  expectOk(ref, `ref update ${branch}`);
  return commit.body.sha;
}

/**
 * DESTRUCTIVE (risk: medium; it force-moves its own branch): opens, or updates, the one PR of an issue, kind and night
 * in the fork, from files already written in the issue's worktree. Safe to rerun: one fixed branch per issue, kind
 * and night (prBranch(issue, kind, nightId)), so a rerun in the same night finds and updates the same PR, and the
 * PR list is read before anything is created. Nothing is pushed with git and no git hook runs: the commit is built
 * through GitHub's Git Data API, so the token stays in a header.
 *
 * In order:
 *   1. Every path is read from the worktree, then scanned with `<tirionExe> secrets scan <abs file> --json
 *      --no-progress` (run, cwd worktree). Any non-zero exit (findings, incomplete coverage, failure) → 'refused',
 *      reason 'secrets_scan:<path>', and nothing reaches GitHub.
 *   2. GET /pulls?state=all&head=<owner>:<branch>. A merged PR → 'merged_already' with that PR (nothing pushed).
 *   3. GET /git/ref/heads/<base> → baseSha; a tree of the files on top of base's tree (POST /git/trees); when the
 *      branch exists and its head commit has that tree and base as its only parent, it is reused, else a new commit
 *      (POST /git/commits, parent baseSha, message title) and the branch is created (POST /git/refs) or force-moved
 *      (PATCH /git/refs/heads/<branch>).
 *   4. An open PR for the branch → PATCH /pulls/<n> with title and body → 'updated'; else POST /pulls { title, head:
 *      branch, base, body, maintainer_can_modify: false } → 'opened'.
 *
 * @param {object} input
 * @param {number} input.issue  Positive integer.
 * @param {'test'|'fix'} input.kind
 * @param {string} input.nightId  The night (as prBranch's nightId); part of the branch name.
 * @param {string} input.worktree  Absolute path of the issue's worktree.
 * @param {string[]} input.paths  Non-empty; relative to the worktree, no '..' part. '\\' becomes '/'; repeats dropped.
 * @param {string} input.title  Non-empty; the commit message and the PR title.
 * @param {string} input.body  The PR description (buildPrBody).
 * @param {string} input.tirionExe  Absolute path of tirion.exe.
 * @param {string} input.token  GitHub token for the fork only.
 * @param {typeof fetch} input.fetch
 * @param {string} [input.forkRepo=FORK_REPO]  Never iamkun/... (checkGithubInput throws 'upstream_refused').
 * @param {string} [input.base=FORK_BASE]  'dev'.
 * @param {Function} [input.run=defaultRun]  Process runner (worktree.js's contract): run(file, args, options) →
 *   { code, stdout, stderr }.
 * @param {(file: string) => Promise<string>} [input.readText]  Default: fs readFile as UTF-8.
 * @returns {Promise<{ outcome: 'opened'|'updated'|'merged_already'|'refused', branch: string, number: number|null,
 *   url: string|null, headSha: string|null, baseSha: string|null, reason: string|null, summary: string }>}
 *   Plain JSON. 'refused': number, url, headSha and baseSha null. 'merged_already': baseSha null, headSha the merged
 *   PR's head. summary: '<outcome> #<number> <headSha first 12>' or 'refused <reason>'.
 * @throws {TypeError} bad input (issue, kind, nightId ('invalid nightId: <value>'), worktree not absolute, paths, title, body, tirionExe, run, readText; and
 *   as checkGithubInput). @throws {Error} 'upstream_refused'; GitHub errors as githubRequest ('github_network:...',
 *   'github_unauthorized:...'); 'github_http:<status>:<what>' for a non-OK reply (a 404 on a branch's ref only means
 *   the branch is not there yet); 'github_malformed:<what>' for a 2xx reply of the wrong shape, or a missing base
 *   branch ('github_malformed:base <base>'); a file that can't be read (ENOENT ...). The step's retry runs it again.
 *   <what>: 'pulls list', 'pull' (a listed PR), 'ref <branch>', 'commit <sha>', 'tree', 'new commit', 'ref update
 *   <branch>' (creating or moving the branch), 'pull create' or 'pull update'.
 * @example await openPr({ issue: 929, kind: 'test', nightId: 'night-2026-12-21', worktree: 'C:\\work\\issue-929', paths: ['test/nightshift/issue-929.test.js'], title: 'test: regression test for dayjs #929', body, tirionExe, token, fetch })
 *   // → { outcome: 'opened', branch: 'nightshift/night-2026-12-21/issue-929-test', number: 14, url: 'https://github.com/Jaisheesh-2006/dayjs-nightshift/pull/14', headSha: '<40 hex>', baseSha: '<40 hex>', reason: null, summary: 'opened #14 1a2b3c4d5e6f' }
 * @example // the same call again → { outcome: 'updated', number: 14, headSha: <the same sha>, ... }
 * @example // the scan finds a key → { outcome: 'refused', reason: 'secrets_scan:test/nightshift/issue-929.test.js', number: null, ... }
 */
export async function openPr(input) {
  const api = checkGithubInput(input);
  const {
    issue, kind, nightId, worktree, title, body, tirionExe, base = FORK_BASE, run = defaultRun,
    readText = (file) => readFile(file, 'utf8'),
  } = input;
  const branch = prBranch(issue, kind, nightId);
  if (typeof worktree !== 'string' || !path.isAbsolute(worktree)) throw new TypeError('worktree must be an absolute path');
  const paths = checkPaths(input.paths);
  if (typeof title !== 'string' || title.trim() === '') throw new TypeError('title must be a non-empty string');
  if (typeof body !== 'string') throw new TypeError('body must be a string');
  if (typeof tirionExe !== 'string' || !path.isAbsolute(tirionExe)) throw new TypeError('tirionExe must be an absolute path');
  if (typeof base !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(base)) throw new TypeError('base must be a branch name');
  if (typeof run !== 'function' || typeof readText !== 'function') throw new TypeError('run and readText must be functions');

  const none = { number: null, url: null, headSha: null, baseSha: null };
  const files = [];
  for (const rel of paths) files.push({ path: rel, content: await readText(path.join(worktree, rel)) });
  const scan = await scanSecrets({ run, tirionExe, worktree, paths });
  if (!scan.clean) {
    const reason = `secrets_scan:${scan.file}`;
    return { outcome: 'refused', branch, ...none, reason, summary: `refused ${reason}` };
  }

  const owner = api.repo.split('/')[0];
  const prs = await existingPrs(api, owner, branch);
  const merged = prs.find((pr) => pr.merged);
  if (merged) {
    return {
      outcome: 'merged_already', branch, number: merged.number, url: merged.url, headSha: merged.headSha, baseSha: null,
      reason: null, summary: `merged_already #${merged.number} ${merged.headSha.slice(0, 12)}`,
    };
  }
  const baseSha = await refSha(api, base);
  expectShape(baseSha !== null, `base ${base}`);
  const headSha = await pushFiles({ api, branch, baseSha, files, message: title });
  const open = prs.find((pr) => pr.state === 'open');
  const res = open
    ? await githubRequest(api, 'PATCH', `/pulls/${open.number}`, { title, body })
    : await githubRequest(api, 'POST', '/pulls', { title, head: branch, base, body, maintainer_can_modify: false });
  const write = open ? 'pull update' : 'pull create';
  expectOk(res, write);
  expectShape(Number.isInteger(res.body?.number) && typeof res.body.html_url === 'string', write);
  const outcome = open ? 'updated' : 'opened';
  return {
    outcome, branch, number: res.body.number, url: res.body.html_url, headSha, baseSha, reason: null,
    summary: `${outcome} #${res.body.number} ${headSha.slice(0, 12)}`,
  };
}

