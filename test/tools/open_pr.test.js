import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  PR_KINDS,
  prBranch,
  buildPrBody,
  openPr,
} from '../../src/tools/open_pr.js';

const TOKEN = 'ghp_super_secret_token';
const REPO = 'Jaisheesh-2006/dayjs-nightshift';
const BASE_SHA = 'a'.repeat(40);
const BASE_TREE = 'b'.repeat(40);
const NEW_TREE = 'c'.repeat(40);
const NEW_COMMIT = 'd'.repeat(40);
const OLD_COMMIT = 'e'.repeat(40);
const OTHER_PARENT = 'f'.repeat(40);
const WORKTREE = path.resolve(os.tmpdir(), 'issue-929');
const FILE = 'test/nightshift/issue-929.test.js';
const NIGHT = 'night-2026-12-21';
const BRANCH = `nightshift/${NIGHT}/issue-929-test`;

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * A fake GitHub. cfg: pulls (list answer), branchHead (sha or null), commits (sha → { tree, parents }),
 * replies ({ '<METHOD> <path>': { status, body } }, exact path or, for the PR list, 'GET /pulls'; replaces that answer).
 */
function fakeGithub(cfg = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(String(url));
    const p = decodeURIComponent(u.pathname + u.search).replace(`/repos/${REPO}`, '');
    let body = null;
    if (init.body) body = JSON.parse(init.body);
    calls.push({ method, url: String(url), path: p, headers: init.headers, body, rawBody: init.body });
    const own = cfg.replies?.[`${method} ${p.startsWith('/pulls?') ? '/pulls' : p}`];
    if (own) return json(own.body, own.status);
    if (method === 'GET' && p.startsWith('/pulls?')) return json(cfg.pulls ?? []);
    if (method === 'GET' && p === '/git/ref/heads/dev') return json({ ref: 'refs/heads/dev', object: { sha: BASE_SHA } });
    if (method === 'GET' && p === `/git/ref/heads/${BRANCH}`) {
      if (!cfg.branchHead) return json({ message: 'Not Found' }, 404);
      return json({ ref: `refs/heads/${BRANCH}`, object: { sha: cfg.branchHead } });
    }
    const commitGet = /^\/git\/commits\/([0-9a-f]{40})$/.exec(p);
    if (method === 'GET' && commitGet) {
      const sha = commitGet[1];
      if (sha === BASE_SHA) return json({ sha, tree: { sha: BASE_TREE }, parents: [] });
      const c = (cfg.commits ?? {})[sha];
      if (c) return json({ sha, tree: { sha: c.tree }, parents: c.parents.map((s) => ({ sha: s })) });
      return json({ message: 'Not Found' }, 404);
    }
    if (method === 'GET' && /^\/git\/trees\//.test(p)) return json({ sha: BASE_TREE, tree: [] });
    if (method === 'POST' && p === '/git/blobs') return json({ sha: '1'.repeat(40) }, 201);
    if (method === 'POST' && p === '/git/trees') return json({ sha: NEW_TREE }, 201);
    if (method === 'POST' && p === '/git/commits') return json({ sha: NEW_COMMIT }, 201);
    if (method === 'POST' && p === '/git/refs') return json({ ref: `refs/heads/${BRANCH}`, object: { sha: NEW_COMMIT } }, 201);
    if (method === 'PATCH' && p === `/git/refs/heads/${BRANCH}`) return json({ object: { sha: NEW_COMMIT } });
    if (method === 'POST' && p === '/pulls') {
      return json({ number: 14, html_url: `https://github.com/${REPO}/pull/14`, head: { sha: NEW_COMMIT } }, 201);
    }
    if (method === 'PATCH' && /^\/pulls\/\d+$/.test(p)) {
      const n = Number(p.split('/')[2]);
      return json({ number: n, html_url: `https://github.com/${REPO}/pull/${n}`, head: { sha: NEW_COMMIT } });
    }
    return json({ message: 'unrouted' }, 404);
  };
  return { fetch, calls };
}

function fakeRun(code = 0, failOn = null) {
  const runs = [];
  const run = async (file, args, options) => {
    runs.push({ file, args, options });
    const bad = failOn && args.some((a) => String(a).includes(failOn));
    return { code: bad ? 2 : code, stdout: '{}', stderr: '' };
  };
  return { run, runs };
}

function baseInput(gh, extra = {}) {
  const { run } = fakeRun();
  return {
    issue: 929,
    kind: 'test',
    nightId: NIGHT,
    worktree: WORKTREE,
    paths: [FILE],
    title: 'test: regression test for dayjs #929',
    body: 'body text',
    tirionExe: path.resolve(os.tmpdir(), 'tirion.exe'),
    token: TOKEN,
    fetch: gh.fetch,
    run,
    readText: async () => "console.log('hi');\n",
    ...extra,
  };
}

const openPull = (over = {}) => ({
  number: 14,
  state: 'open',
  merged: false,
  merged_at: null,
  html_url: `https://github.com/${REPO}/pull/14`,
  head: { sha: OLD_COMMIT, ref: BRANCH },
  ...over,
});

test('PR_KINDS is frozen test and fix', () => {
  assert.deepEqual([...PR_KINDS], ['test', 'fix']);
  assert.ok(Object.isFrozen(PR_KINDS));
});

test('prBranch builds the fixed branch name', () => {
  assert.equal(prBranch(929, 'test', NIGHT), 'nightshift/night-2026-12-21/issue-929-test');
  assert.equal(prBranch(12, 'fix', 'n.1_x'), 'nightshift/n.1_x/issue-12-fix');
});

test('prBranch throws TypeError for an invalid nightId', () => {
  for (const bad of ['a/b', '', '-lead', 'has space', 'x'.repeat(65), undefined, null, 5]) {
    assert.throws(() => prBranch(929, 'test', bad), TypeError, String(bad));
  }
  assert.throws(() => prBranch(929, 'test', 'a/b'), { name: 'TypeError', message: 'invalid nightId: a/b' });
});

test('prBranch throws TypeError for bad issue or kind', () => {
  assert.throws(() => prBranch(0, 'test'), TypeError);
  assert.throws(() => prBranch(1.5, 'test'), TypeError);
  assert.throws(() => prBranch('9', 'test'), TypeError);
  assert.throws(() => prBranch(9, 'other'), TypeError);
  assert.throws(() => prBranch(9), TypeError);
  assert.throws(() => prBranch(0, 'test', NIGHT), TypeError);
  assert.throws(() => prBranch(9, 'other', NIGHT), TypeError);
});

test('buildPrBody for a test with a chain head', () => {
  const body = buildPrBody({
    issue: 929,
    kind: 'test',
    summary: 'reported failed_assertion, latest passed, fix 1.10.5',
    chainHead: { index: 41, hash: 'ab12' },
  });
  const lines = body.split('\n');
  assert.equal(lines[0], 'Regression test written by the Still Broken? night agents for `iamkun/dayjs#929`.');
  assert.equal(lines[1], '');
  assert.equal(lines[2], 'reported failed_assertion, latest passed, fix 1.10.5');
  assert.equal(lines[3], '');
  assert.equal(lines[4], 'Audit chain: entry 41, hash `ab12`.');
  assert.equal(lines[5], '');
  assert.match(lines[6], /^Merged by the agents only after CI and the SonarQube gate pass with no new issues\./);
});

test('buildPrBody for a fix without a chain head', () => {
  const body = buildPrBody({ issue: 12, kind: 'fix', summary: 's' });
  const lines = body.split('\n');
  assert.equal(lines[0], 'Fix written by the Still Broken? night agents for `iamkun/dayjs#12`.');
  assert.ok(lines.includes('Audit chain: not recorded.'));
  assert.ok(body.includes('A human reviews and merges this fix; agents never merge fixes.'));
  assert.ok(!body.includes('Merged by the agents'));
});

test('buildPrBody accepts an explicit null chainHead', () => {
  const body = buildPrBody({ issue: 12, kind: 'test', summary: 's', chainHead: null });
  assert.ok(body.includes('Audit chain: not recorded.'));
});

test('buildPrBody names the upstream issue only inside a code span', () => {
  const body = buildPrBody({ issue: 929, kind: 'test', summary: 'x', chainHead: { index: 0, hash: 'h' } });
  const stripped = body.replace(/`[^`]*`/g, '');
  assert.ok(!stripped.includes('iamkun'));
  assert.ok(!/#929/.test(stripped));
  assert.ok(!/https?:\/\/github\.com\/iamkun/.test(body));
  assert.ok(body.includes('`iamkun/dayjs#929`'));
});

test('buildPrBody turns newlines in the summary into spaces', () => {
  const body = buildPrBody({ issue: 1, kind: 'test', summary: 'one\ntwo\r\nthree' });
  assert.ok(!/two\r?\nthree/.test(body));
  assert.ok(/one\s+two\s+three/.test(body));
  assert.ok(body.split('\n').some((l) => l.startsWith('one ') && l.includes('three')));
});

test('buildPrBody throws TypeError on bad input', () => {
  const ok = { issue: 1, kind: 'test', summary: 's' };
  assert.throws(() => buildPrBody({ ...ok, issue: 0 }), TypeError);
  assert.throws(() => buildPrBody({ ...ok, kind: 'x' }), TypeError);
  assert.throws(() => buildPrBody({ ...ok, summary: 5 }), TypeError);
  assert.throws(() => buildPrBody({ ...ok, chainHead: { index: -1, hash: 'h' } }), TypeError);
  assert.throws(() => buildPrBody({ ...ok, chainHead: { index: 1.5, hash: 'h' } }), TypeError);
  assert.throws(() => buildPrBody({ ...ok, chainHead: { index: 1, hash: '' } }), TypeError);
});

test('openPr opens a new PR and creates the branch', async () => {
  const gh = fakeGithub();
  const out = await openPr(baseInput(gh));
  assert.equal(out.outcome, 'opened');
  assert.equal(out.branch, BRANCH);
  assert.equal(out.number, 14);
  assert.equal(out.url, `https://github.com/${REPO}/pull/14`);
  assert.equal(out.headSha, NEW_COMMIT);
  assert.equal(out.baseSha, BASE_SHA);
  assert.equal(out.reason, null);
  assert.equal(out.summary, `opened #14 ${NEW_COMMIT.slice(0, 12)}`);

  const commit = gh.calls.find((c) => c.method === 'POST' && c.path === '/git/commits');
  assert.ok(commit);
  assert.deepEqual(commit.body.parents, [BASE_SHA]);
  assert.equal(commit.body.message, 'test: regression test for dayjs #929');
  assert.ok(gh.calls.some((c) => c.method === 'POST' && c.path === '/git/trees'));
  const ref = gh.calls.find((c) => c.method === 'POST' && c.path === '/git/refs');
  assert.ok(ref);
  assert.equal(ref.body.ref, `refs/heads/${BRANCH}`);
  assert.equal(ref.body.sha, NEW_COMMIT);
  assert.ok(!gh.calls.some((c) => c.method === 'PATCH'));
  const pr = gh.calls.find((c) => c.method === 'POST' && c.path === '/pulls');
  assert.deepEqual(pr.body, {
    title: 'test: regression test for dayjs #929',
    head: BRANCH,
    base: 'dev',
    body: 'body text',
    maintainer_can_modify: false,
  });
});

test('openPr lists PRs of the branch with state=all and the owner-qualified head first', async () => {
  const gh = fakeGithub();
  await openPr(baseInput(gh));
  const first = gh.calls[0];
  assert.equal(first.method, 'GET');
  assert.ok(first.path.startsWith('/pulls?'));
  assert.ok(first.path.includes('state=all'));
  assert.ok(first.path.includes(`head=Jaisheesh-2006:${BRANCH}`));
});

test('openPr keeps the token only in the Authorization header', async () => {
  const gh = fakeGithub();
  const out = await openPr(baseInput(gh));
  for (const c of gh.calls) {
    assert.ok(!c.url.includes(TOKEN));
    assert.ok(!String(c.rawBody ?? '').includes(TOKEN));
    const h = c.headers ?? {};
    const key = Object.keys(h).find((k) => k.toLowerCase() === 'authorization');
    assert.ok(key && h[key].includes(TOKEN));
  }
  assert.ok(!JSON.stringify(out).includes(TOKEN));
});

test('openPr updates an open PR for the branch', async () => {
  const gh = fakeGithub({ pulls: [openPull()] });
  const out = await openPr(baseInput(gh));
  assert.equal(out.outcome, 'updated');
  assert.equal(out.number, 14);
  assert.equal(out.headSha, NEW_COMMIT);
  assert.equal(out.baseSha, BASE_SHA);
  assert.equal(out.summary, `updated #14 ${NEW_COMMIT.slice(0, 12)}`);
  const patch = gh.calls.find((c) => c.method === 'PATCH' && c.path === '/pulls/14');
  assert.ok(patch);
  assert.equal(patch.body.title, 'test: regression test for dayjs #929');
  assert.equal(patch.body.body, 'body text');
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && c.path === '/pulls'));
});

test('openPr returns merged_already and writes nothing', async () => {
  const merged = openPull({ state: 'closed', merged: true, merged_at: '2026-12-20T01:00:00Z' });
  const gh = fakeGithub({ pulls: [merged] });
  const out = await openPr(baseInput(gh));
  assert.equal(out.outcome, 'merged_already');
  assert.equal(out.number, 14);
  assert.equal(out.url, `https://github.com/${REPO}/pull/14`);
  assert.equal(out.headSha, OLD_COMMIT);
  assert.equal(out.baseSha, null);
  assert.equal(out.reason, null);
  assert.equal(out.summary, `merged_already #14 ${OLD_COMMIT.slice(0, 12)}`);
  assert.ok(gh.calls.every((c) => c.method === 'GET'));
});

test('openPr is refused when the secrets scan fails, with no GitHub call', async () => {
  const gh = fakeGithub();
  const { run, runs } = fakeRun(0, 'issue-929');
  const out = await openPr(baseInput(gh, { run }));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, `secrets_scan:${FILE}`);
  assert.equal(out.number, null);
  assert.equal(out.url, null);
  assert.equal(out.headSha, null);
  assert.equal(out.baseSha, null);
  assert.equal(out.branch, BRANCH);
  assert.equal(out.summary, `refused secrets_scan:${FILE}`);
  assert.equal(gh.calls.length, 0);
  assert.equal(runs.length, 1);
});

test('openPr runs tirion secrets scan on each absolute file in the worktree', async () => {
  const gh = fakeGithub();
  const { run, runs } = fakeRun();
  const exe = path.resolve(os.tmpdir(), 'tirion.exe');
  await openPr(baseInput(gh, { run, tirionExe: exe, paths: [FILE, 'src/x.js'] }));
  assert.equal(runs.length, 2);
  assert.equal(runs[0].file, exe);
  assert.deepEqual(runs[0].args.slice(0, 2), ['secrets', 'scan']);
  assert.equal(runs[0].args[2], path.resolve(WORKTREE, FILE));
  assert.ok(runs[0].args.includes('--json'));
  assert.ok(runs[0].args.includes('--no-progress'));
  assert.equal(runs[0].options.cwd, WORKTREE);
});

test('openPr normalises backslashes and drops repeated paths', async () => {
  const gh = fakeGithub();
  const { run, runs } = fakeRun();
  await openPr(baseInput(gh, { run, paths: ['test\\nightshift\\issue-929.test.js', FILE] }));
  assert.equal(runs.length, 1);
  const tree = gh.calls.find((c) => c.path === '/git/trees');
  assert.ok(tree);
  assert.ok(JSON.stringify(tree.body).includes(FILE));
  assert.ok(!JSON.stringify(tree.body).includes('\\\\'));
});

test('openPr reuses a branch commit with the same tree and parent', async () => {
  const gh = fakeGithub({
    pulls: [openPull()],
    branchHead: OLD_COMMIT,
    commits: { [OLD_COMMIT]: { tree: NEW_TREE, parents: [BASE_SHA] } },
  });
  const out = await openPr(baseInput(gh));
  assert.equal(out.outcome, 'updated');
  assert.equal(out.headSha, OLD_COMMIT);
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && c.path === '/git/commits'));
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && c.path === '/git/refs'));
  assert.ok(!gh.calls.some((c) => c.path.startsWith('/git/refs/heads') && c.method === 'PATCH'));
});

test('openPr force-moves an existing branch whose commit differs', async () => {
  const gh = fakeGithub({
    pulls: [openPull()],
    branchHead: OLD_COMMIT,
    commits: { [OLD_COMMIT]: { tree: '9'.repeat(40), parents: [BASE_SHA] } },
  });
  const out = await openPr(baseInput(gh));
  assert.equal(out.outcome, 'updated');
  assert.equal(out.headSha, NEW_COMMIT);
  assert.ok(gh.calls.some((c) => c.method === 'POST' && c.path === '/git/commits'));
  const move = gh.calls.find((c) => c.method === 'PATCH' && c.path === `/git/refs/heads/${BRANCH}`);
  assert.ok(move);
  assert.equal(move.body.sha, NEW_COMMIT);
  assert.equal(move.body.force, true);
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && c.path === '/git/refs'));
});

test('openPr force-moves when the existing commit has a different parent', async () => {
  const gh = fakeGithub({
    branchHead: OLD_COMMIT,
    commits: { [OLD_COMMIT]: { tree: NEW_TREE, parents: [OTHER_PARENT] } },
  });
  const out = await openPr(baseInput(gh));
  assert.equal(out.outcome, 'opened');
  assert.ok(gh.calls.some((c) => c.method === 'POST' && c.path === '/git/commits'));
  assert.ok(gh.calls.some((c) => c.method === 'PATCH' && c.path === `/git/refs/heads/${BRANCH}`));
});

test('openPr refuses the upstream repository before any call', async () => {
  const gh = fakeGithub();
  await assert.rejects(openPr(baseInput(gh, { forkRepo: 'iamkun/dayjs' })), { message: 'upstream_refused' });
  assert.equal(gh.calls.length, 0);
});

test('openPr throws TypeError on bad input', async () => {
  const gh = fakeGithub();
  const cases = [
    { issue: 0 },
    { kind: 'other' },
    { nightId: 'a/b' },
    { nightId: undefined },
    { worktree: 'relative/dir' },
    { paths: [] },
    { paths: ['../escape.js'] },
    { title: '' },
    { body: 5 },
    { tirionExe: '' },
    { run: 'no' },
    { readText: 'no' },
    { token: '' },
  ];
  for (const over of cases) {
    await assert.rejects(openPr(baseInput(gh, over)), TypeError, JSON.stringify(over));
  }
});

test('openPr rejects with github_unauthorized on 401', async () => {
  const fetch = async () => json({ message: 'Bad credentials' }, 401);
  await assert.rejects(openPr(baseInput({ fetch })), { message: 'github_unauthorized:401' });
});

test('openPr rejects with github_network when fetch rejects', async () => {
  const fetch = async () => {
    throw new Error('offline');
  };
  await assert.rejects(openPr(baseInput({ fetch })), { message: 'github_network:offline' });
});

test('openPr rejects github_malformed when the PR list is not an array', async () => {
  const fetch = async () => json({ not: 'an array' });
  await assert.rejects(openPr(baseInput({ fetch })), /^Error: github_malformed:/);
});

/** The scenarios that reach each request: [name, request, cfg, what]. */
const EXISTING = { branchHead: OLD_COMMIT, commits: { [OLD_COMMIT]: { tree: '9'.repeat(40), parents: [BASE_SHA] } } };
const REQUESTS = [
  ['the PR list', 'GET /pulls', {}, 'pulls list'],
  ['the base ref', 'GET /git/ref/heads/dev', {}, 'ref dev'],
  ['the branch ref', `GET /git/ref/heads/${BRANCH}`, {}, `ref ${BRANCH}`],
  ['the branch head commit', `GET /git/commits/${OLD_COMMIT}`, EXISTING, `commit ${OLD_COMMIT}`],
  ['the tree', 'POST /git/trees', {}, 'tree'],
  ['the new commit', 'POST /git/commits', {}, 'new commit'],
  ['the PR creation', 'POST /pulls', {}, 'pull create'],
  ['the PR update', 'PATCH /pulls/14', { pulls: [openPull()] }, 'pull update'],
];

for (const [name, request, cfg, what] of REQUESTS) {
  test(`openPr: ${name} answered with 502 rejects github_http:502:${what}`, async () => {
    const gh = fakeGithub({ ...cfg, replies: { [request]: { status: 502, body: { message: 'Bad gateway' } } } });
    await assert.rejects(openPr(baseInput(gh)), { message: `github_http:502:${what}` });
  });

  test(`openPr: ${name} answered with 200 and a bad body rejects github_malformed:${what}`, async () => {
    const gh = fakeGithub({ ...cfg, replies: { [request]: { status: 200, body: { unexpected: true } } } });
    await assert.rejects(openPr(baseInput(gh)), { message: `github_malformed:${what}` });
  });
}

test('openPr: moving an existing branch answered with 502 rejects github_http:502:ref update <branch>', async () => {
  const gh = fakeGithub({ ...EXISTING, replies: { [`PATCH /git/refs/heads/${BRANCH}`]: { status: 502, body: null } } });
  await assert.rejects(openPr(baseInput(gh)), { message: `github_http:502:ref update ${BRANCH}` });
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && c.path === '/pulls'), 'no PR is opened');
});

test('openPr: creating the branch answered with 502 rejects github_http:502 naming the branch', async () => {
  const gh = fakeGithub({ replies: { 'POST /git/refs': { status: 502, body: null } } });
  // The contract lists 'ref <branch>' and 'ref update <branch>' but does not say which one names the creation.
  await assert.rejects(openPr(baseInput(gh)), (error) => [`github_http:502:ref update ${BRANCH}`, `github_http:502:ref ${BRANCH}`].includes(error.message));
  assert.ok(!gh.calls.some((c) => c.method === 'POST' && c.path === '/pulls'), 'no PR is opened');
});

test('openPr: a missing base branch rejects github_malformed:base <base>', async () => {
  const gh = fakeGithub({ replies: { 'GET /git/ref/heads/dev': { status: 404, body: { message: 'Not Found' } } } });
  await assert.rejects(openPr(baseInput(gh)), { message: 'github_malformed:base dev' });
});

test('openPr: a listed PR of the wrong shape rejects github_malformed:pull', async () => {
  const gh = fakeGithub({ pulls: [openPull({ number: 'x' })] });
  await assert.rejects(openPr(baseInput(gh)), { message: 'github_malformed:pull' });
});

test('openPr rejects when a file cannot be read', async () => {
  const gh = fakeGithub();
  const readText = async () => {
    const e = new Error('ENOENT: no such file');
    e.code = 'ENOENT';
    throw e;
  };
  await assert.rejects(openPr(baseInput(gh, { readText })), /ENOENT/);
});

test('openPr: the same issue on two nights gives two branches', async () => {
  const gh1 = fakeGithub();
  const gh2 = fakeGithub();
  const a = await openPr(baseInput(gh1, { nightId: 'night-2026-12-21' }));
  const b = await openPr(baseInput(gh2, { nightId: 'night-2026-12-22' }));
  assert.equal(a.branch, 'nightshift/night-2026-12-21/issue-929-test');
  assert.equal(b.branch, 'nightshift/night-2026-12-22/issue-929-test');
  assert.notEqual(a.branch, b.branch);
  const pr = gh2.calls.find((c) => c.method === 'POST' && c.path === '/pulls');
  assert.equal(pr.body.head, b.branch);
  assert.ok(gh2.calls[0].path.includes(`head=Jaisheesh-2006:${b.branch}`));
});

test('openPr: a rerun in one night finds the open PR and updates it, with no second PR', async () => {
  const first = fakeGithub();
  const out1 = await openPr(baseInput(first));
  assert.equal(out1.outcome, 'opened');
  const second = fakeGithub({
    pulls: [openPull({ head: { sha: NEW_COMMIT, ref: out1.branch } })],
    branchHead: NEW_COMMIT,
    commits: { [NEW_COMMIT]: { tree: NEW_TREE, parents: [BASE_SHA] } },
  });
  const out2 = await openPr(baseInput(second));
  assert.equal(out2.outcome, 'updated');
  assert.equal(out2.branch, out1.branch);
  assert.equal(out2.number, 14);
  assert.ok(!second.calls.some((c) => c.method === 'POST' && c.path === '/pulls'));
});

test('openPr returns plain JSON', async () => {
  const gh = fakeGithub();
  const out = await openPr(baseInput(gh));
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
});
