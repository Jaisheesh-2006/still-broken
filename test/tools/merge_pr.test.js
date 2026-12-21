import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciState, closePr, closeStalePr, mergeRegressionPr } from '../../src/tools/merge_pr.js';

const TOKEN = 'ghp_merge_secret';
const REPO = 'Jaisheesh-2006/dayjs-nightshift';
const SHA = '1'.repeat(40);
const OTHER_SHA = '2'.repeat(40);

function json(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const run = (name, status, conclusion) => ({ name, status, conclusion });

/**
 * cfg: pull (body or function), checks (array of check_runs bodies, consumed in order; last repeats),
 * merge ({ status, body }).
 */
function fakeGithub(cfg = {}) {
  const calls = [];
  let checkIdx = 0;
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(String(url));
    const p = u.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '') + u.search;
    calls.push({ method, url: String(url), path: p, headers: init.headers, rawBody: init.body, body: init.body ? JSON.parse(init.body) : null });
    if (method === 'GET' && /^\/pulls\/\d+$/.test(p)) {
      return json(cfg.pull ?? { number: 14, state: 'open', merged: false, merged_at: null, head: { sha: SHA } });
    }
    if (method === 'GET' && /^\/commits\/[0-9a-f]{40}\/check-runs/.test(p)) {
      const list = cfg.checks ?? [[run('check / lint-and-test', 'completed', 'success')]];
      const runs = list[Math.min(checkIdx, list.length - 1)];
      checkIdx += 1;
      return json({ total_count: runs.length, check_runs: runs });
    }
    if (method === 'PUT' && /^\/pulls\/\d+\/merge$/.test(p)) {
      const m = cfg.merge ?? { status: 200, body: { merged: true, sha: SHA } };
      return json(m.body, m.status);
    }
    return json({ message: 'unrouted' }, 404);
  };
  return { fetch, calls };
}

function clock() {
  let t = 1_000_000;
  const sleeps = [];
  return {
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
}

const goodGate = (sha = SHA) => ({ outcome: 'passed', analysedSha: sha });

function input(gh, extra = {}) {
  const c = clock();
  return { number: 14, headSha: SHA, gate: goodGate(), token: TOKEN, fetch: gh.fetch, now: c.now, sleep: c.sleep, ...extra };
}

test('ciState is pending when there are no runs', async () => {
  const gh = fakeGithub({ checks: [[]] });
  const out = await ciState({ sha: SHA, token: TOKEN, fetch: gh.fetch });
  assert.deepEqual(out, { state: 'pending', runs: [] });
});

test('ciState is pending while any run is not completed', async () => {
  const runs = [run('a', 'completed', 'success'), run('b', 'in_progress', null)];
  const gh = fakeGithub({ checks: [runs] });
  const out = await ciState({ sha: SHA, token: TOKEN, fetch: gh.fetch });
  assert.equal(out.state, 'pending');
  assert.deepEqual(out.runs, runs);
});

test('ciState is passed for success, neutral and skipped', async () => {
  const runs = [run('a', 'completed', 'success'), run('b', 'completed', 'neutral'), run('c', 'completed', 'skipped')];
  const gh = fakeGithub({ checks: [runs] });
  const out = await ciState({ sha: SHA, token: TOKEN, fetch: gh.fetch });
  assert.equal(out.state, 'passed');
  assert.deepEqual(out.runs, runs);
});

test('ciState is failed for failure, cancelled and timed_out', async () => {
  for (const conclusion of ['failure', 'cancelled', 'timed_out']) {
    const gh = fakeGithub({ checks: [[run('a', 'completed', 'success'), run('b', 'completed', conclusion)]] });
    const out = await ciState({ sha: SHA, token: TOKEN, fetch: gh.fetch });
    assert.equal(out.state, 'failed', conclusion);
  }
});

test('ciState makes one request to the check-runs URL', async () => {
  const gh = fakeGithub();
  await ciState({ sha: SHA, token: TOKEN, fetch: gh.fetch });
  assert.equal(gh.calls.length, 1);
  assert.equal(gh.calls[0].method, 'GET');
  assert.ok(gh.calls[0].url.endsWith(`/repos/${REPO}/commits/${SHA}/check-runs?per_page=100`));
});

test('ciState honours forkRepo', async () => {
  const gh = fakeGithub();
  await ciState({ forkRepo: 'me/other', sha: SHA, token: TOKEN, fetch: gh.fetch });
  assert.ok(gh.calls[0].url.includes('/repos/me/other/commits/'));
});

test('ciState throws TypeError for a bad sha', async () => {
  const gh = fakeGithub();
  for (const sha of ['abc', 'A'.repeat(40), 'g'.repeat(40), undefined, 5]) {
    await assert.rejects(ciState({ sha, token: TOKEN, fetch: gh.fetch }), TypeError);
  }
  assert.equal(gh.calls.length, 0);
});

test('ciState refuses upstream and bad token', async () => {
  const gh = fakeGithub();
  await assert.rejects(ciState({ forkRepo: 'iamkun/dayjs', sha: SHA, token: TOKEN, fetch: gh.fetch }), {
    message: 'upstream_refused',
  });
  await assert.rejects(ciState({ sha: SHA, token: '', fetch: gh.fetch }), TypeError);
});

test('ciState rejects github_malformed:check runs without a check_runs array', async () => {
  const fetch = async () => json({ total_count: 0 });
  await assert.rejects(ciState({ sha: SHA, token: TOKEN, fetch }), { message: 'github_malformed:check runs' });
});

test('ciState rejects github_http:<status>:check runs for a reply that is not 2xx', async () => {
  for (const status of [404, 429, 502]) {
    const fetch = async () => json({ message: 'x' }, status);
    await assert.rejects(ciState({ sha: SHA, token: TOKEN, fetch }), { message: `github_http:${status}:check runs` });
  }
});

test('ciState rejects on 401 and on network failure', async () => {
  await assert.rejects(ciState({ sha: SHA, token: TOKEN, fetch: async () => json({}, 401) }), {
    message: 'github_unauthorized:401',
  });
  const fetch = async () => {
    throw new Error('down');
  };
  await assert.rejects(ciState({ sha: SHA, token: TOKEN, fetch }), { message: 'github_network:down' });
});

test('mergeRegressionPr merges after the gate and CI pass', async () => {
  const gh = fakeGithub();
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'merged');
  assert.equal(out.reason, null);
  assert.equal(out.number, 14);
  assert.equal(out.headSha, SHA);
  assert.deepEqual(out.ci, [run('check / lint-and-test', 'completed', 'success')]);
  assert.equal(out.summary, 'merged #14');
  const put = gh.calls.find((c) => c.method === 'PUT');
  assert.ok(put);
  assert.ok(put.url.endsWith(`/repos/${REPO}/pulls/14/merge`));
  assert.deepEqual(put.body, { sha: SHA, merge_method: 'squash' });
});

test('mergeRegressionPr refuses gate_not_passed without any request', async () => {
  const gh = fakeGithub();
  const out = await mergeRegressionPr(input(gh, { gate: { outcome: 'failed', analysedSha: SHA } }));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'gate_not_passed');
  assert.deepEqual(out.ci, []);
  assert.equal(out.number, 14);
  assert.equal(out.headSha, SHA);
  assert.equal(out.summary, 'refused #14 gate_not_passed');
  assert.equal(gh.calls.length, 0);
});

test('mergeRegressionPr refuses gate_not_passed when the gate analysed another sha', async () => {
  const gh = fakeGithub();
  const out = await mergeRegressionPr(input(gh, { gate: goodGate(OTHER_SHA) }));
  assert.equal(out.reason, 'gate_not_passed');
  assert.equal(gh.calls.length, 0);
});

test('mergeRegressionPr refuses gate_not_passed for a not-computed or non-gate value', async () => {
  const gh = fakeGithub();
  const out = await mergeRegressionPr(input(gh, { gate: { outcome: 'not_computed', analysedSha: SHA } }));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'gate_not_passed');
  assert.equal(gh.calls.length, 0);
});

test('mergeRegressionPr reports merged for an already merged PR, without a merge request', async () => {
  const gh = fakeGithub({
    pull: { number: 14, state: 'closed', merged: true, merged_at: '2026-12-20T00:00:00Z', head: { sha: SHA } },
  });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'merged');
  assert.equal(out.reason, null);
  assert.equal(out.summary, 'merged #14');
  assert.ok(!gh.calls.some((c) => c.method === 'PUT'));
});

test('mergeRegressionPr refuses pr_closed for a closed unmerged PR', async () => {
  const gh = fakeGithub({
    pull: { number: 14, state: 'closed', merged: false, merged_at: null, head: { sha: SHA } },
  });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'pr_closed');
  assert.equal(out.summary, 'refused #14 pr_closed');
  assert.ok(!gh.calls.some((c) => c.method === 'PUT'));
});

test('mergeRegressionPr refuses head_moved when the PR head is not headSha', async () => {
  const gh = fakeGithub({
    pull: { number: 14, state: 'open', merged: false, merged_at: null, head: { sha: OTHER_SHA } },
  });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'head_moved');
  assert.equal(out.summary, 'refused #14 head_moved');
  assert.ok(!gh.calls.some((c) => c.method === 'PUT'));
});

test('mergeRegressionPr polls CI while pending then merges', async () => {
  const gh = fakeGithub({
    checks: [[], [run('ci', 'in_progress', null)], [run('ci', 'completed', 'success')]],
  });
  const c = clock();
  const out = await mergeRegressionPr(input(gh, { now: c.now, sleep: c.sleep, intervalMs: 500, timeoutMs: 60_000 }));
  assert.equal(out.outcome, 'merged');
  assert.equal(gh.calls.filter((x) => x.path.includes('/check-runs')).length, 3);
  assert.deepEqual(c.sleeps, [500, 500]);
  assert.deepEqual(out.ci, [run('ci', 'completed', 'success')]);
});

test('mergeRegressionPr refuses ci_failed and returns the runs', async () => {
  const failed = [run('ci', 'completed', 'failure')];
  const gh = fakeGithub({ checks: [failed] });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'ci_failed');
  assert.deepEqual(out.ci, failed);
  assert.equal(out.summary, 'refused #14 ci_failed');
  assert.ok(!gh.calls.some((c) => c.method === 'PUT'));
});

test('mergeRegressionPr refuses ci_timeout when CI stays pending', async () => {
  const pending = [run('ci', 'queued', null)];
  const gh = fakeGithub({ checks: [pending] });
  const c = clock();
  const out = await mergeRegressionPr(input(gh, { now: c.now, sleep: c.sleep, intervalMs: 1000, timeoutMs: 3000 }));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'ci_timeout');
  assert.deepEqual(out.ci, pending);
  assert.equal(out.summary, 'refused #14 ci_timeout');
  assert.ok(!gh.calls.some((x) => x.method === 'PUT'));
  assert.ok(gh.calls.filter((x) => x.path.includes('/check-runs')).length >= 2);
  assert.ok(c.sleeps.length >= 1);
  assert.ok(c.sleeps.every((ms) => ms === 1000));
});

test('mergeRegressionPr refuses merge_405 when not mergeable', async () => {
  const gh = fakeGithub({ merge: { status: 405, body: { message: 'Pull Request is not mergeable' } } });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'merge_405');
  assert.equal(out.summary, 'refused #14 merge_405');
});

test('mergeRegressionPr refuses merge_409 when the head changed', async () => {
  const gh = fakeGithub({ merge: { status: 409, body: { message: 'Head branch was modified' } } });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.reason, 'merge_409');
});

test('mergeRegressionPr rejects github_malformed:merge when 200 but merged is not true', async () => {
  for (const body of [{ merged: false, message: 'nope' }, {}, null, { merged: 'true' }]) {
    const gh = fakeGithub({ merge: { status: 200, body } });
    await assert.rejects(mergeRegressionPr(input(gh)), { message: 'github_malformed:merge' }, JSON.stringify(body));
  }
});

test('mergeRegressionPr refuses merge_<status> for any other 4xx but 429', async () => {
  for (const status of [404, 422]) {
    const gh = fakeGithub({ merge: { status, body: { message: 'no' } } });
    const out = await mergeRegressionPr(input(gh));
    assert.equal(out.outcome, 'refused');
    assert.equal(out.reason, `merge_${status}`);
  }
});

test('mergeRegressionPr rejects github_http:<status>:merge for a 429 or a 5xx, so the step runs again', async () => {
  for (const status of [429, 500, 502, 503]) {
    const gh = fakeGithub({ merge: { status, body: { message: 'later' } } });
    await assert.rejects(mergeRegressionPr(input(gh)), { message: `github_http:${status}:merge` });
  }
});

test('mergeRegressionPr: a merge answered with 502 that did go through is found merged on the rerun', async () => {
  const gh = fakeGithub({ merge: { status: 502, body: null } });
  await assert.rejects(mergeRegressionPr(input(gh)), { message: 'github_http:502:merge' });
  const again = fakeGithub({ pull: { number: 14, state: 'closed', merged: true, merged_at: '2026-12-20T00:00:00Z', head: { sha: SHA } } });
  const out = await mergeRegressionPr(input(again));
  assert.equal(out.outcome, 'merged');
  assert.ok(!again.calls.some((c) => c.method === 'PUT'));
});

test('mergeRegressionPr rejects github_http:502:pull when the PR cannot be read, and never merges', async () => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push(init.method ?? 'GET');
    return json({ message: 'Bad gateway' }, 502);
  };
  await assert.rejects(mergeRegressionPr(input({ fetch })), { message: 'github_http:502:pull' });
  assert.deepEqual(calls, ['GET']);
});

test('mergeRegressionPr passes on ciState errors and never merges', async () => {
  for (const [reply, message] of [
    [json({ message: 'x' }, 502), 'github_http:502:check runs'],
    [json({ total_count: 0 }), 'github_malformed:check runs'],
  ]) {
    const gh = fakeGithub();
    const fetch = async (url, init) => (String(url).includes('/check-runs') ? reply : gh.fetch(url, init));
    await assert.rejects(mergeRegressionPr(input({ fetch })), { message });
    assert.ok(!gh.calls.some((c) => c.method === 'PUT'));
  }
});

test('mergeRegressionPr keeps the token only in the Authorization header', async () => {
  const gh = fakeGithub();
  await mergeRegressionPr(input(gh));
  for (const call of gh.calls) {
    assert.ok(!call.url.includes(TOKEN));
    assert.ok(!String(call.rawBody ?? '').includes(TOKEN));
  }
});

test('mergeRegressionPr throws TypeError on bad input', async () => {
  const gh = fakeGithub();
  const cases = [
    { number: 0 },
    { number: 1.5 },
    { headSha: 'short' },
    { headSha: 'Z'.repeat(40) },
    { timeoutMs: 0 },
    { intervalMs: -1 },
    { token: '' },
  ];
  for (const over of cases) {
    await assert.rejects(mergeRegressionPr(input(gh, over)), TypeError, JSON.stringify(over));
  }
});

test('mergeRegressionPr refuses the upstream repository', async () => {
  const gh = fakeGithub();
  await assert.rejects(mergeRegressionPr(input(gh, { forkRepo: 'iamkun/dayjs' })), { message: 'upstream_refused' });
  assert.equal(gh.calls.length, 0);
});

test('mergeRegressionPr rejects github_malformed:pull for a bad PR body', async () => {
  const gh = fakeGithub({ pull: { unexpected: true } });
  await assert.rejects(mergeRegressionPr(input(gh)), { message: 'github_malformed:pull' });
});

test('mergeRegressionPr propagates github_unauthorized', async () => {
  const fetch = async () => json({ message: 'Bad credentials' }, 401);
  await assert.rejects(mergeRegressionPr(input({ fetch })), { message: 'github_unauthorized:401' });
});

// ---------- closePr ----------

/**
 * A fake GitHub for closePr: GET /pulls/<n> answers `pull`; PATCH /pulls/<n> answers `patch` ({ status, body }).
 */
function closeGithub({ pull, patch } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(String(url));
    const p = u.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '') + u.search;
    calls.push({ method, url: String(url), path: p, headers: init.headers, rawBody: init.body, body: init.body ? JSON.parse(init.body) : null });
    if (method === 'GET' && /^\/pulls\/\d+$/.test(p)) return json(pull === undefined ? { number: 15, state: 'open', merged: false, merged_at: null, head: { sha: SHA } } : pull);
    if (method === 'PATCH' && /^\/pulls\/\d+$/.test(p)) {
      const m = patch ?? { status: 200, body: { number: 15, state: 'closed', merged: false } };
      return json(m.body, m.status);
    }
    return json({ message: 'unrouted' }, 404);
  };
  return { fetch, calls };
}

const closeInput = (gh, extra = {}) => ({ number: 15, token: TOKEN, fetch: gh.fetch, ...extra });

test('closePr closes an open PR: GET, then PATCH { state: closed }', async () => {
  const gh = closeGithub();
  const out = await closePr(closeInput(gh));
  assert.deepEqual(out, { outcome: 'closed', number: 15, summary: 'closed #15' });
  assert.deepEqual(gh.calls.map((c) => c.method), ['GET', 'PATCH']);
  assert.ok(gh.calls[0].url.endsWith(`/repos/${REPO}/pulls/15`));
  assert.ok(gh.calls[1].url.endsWith(`/repos/${REPO}/pulls/15`));
  assert.deepEqual(gh.calls[1].body, { state: 'closed' });
});

test('closePr leaves an already closed PR alone: closed, no PATCH', async () => {
  const gh = closeGithub({ pull: { number: 15, state: 'closed', merged: false, merged_at: null, head: { sha: SHA } } });
  const out = await closePr(closeInput(gh));
  assert.deepEqual(out, { outcome: 'closed', number: 15, summary: 'closed #15' });
  assert.ok(!gh.calls.some((c) => c.method === 'PATCH'));
});

test('closePr leaves a merged PR alone: merged, no PATCH', async () => {
  const gh = closeGithub({ pull: { number: 15, state: 'closed', merged: true, merged_at: '2026-12-20T00:00:00Z', head: { sha: SHA } } });
  const out = await closePr(closeInput(gh));
  assert.deepEqual(out, { outcome: 'merged', number: 15, summary: 'merged #15' });
  assert.ok(!gh.calls.some((c) => c.method === 'PATCH'));
});

test('closePr is safe to rerun: the second call finds the PR closed and sends no second PATCH', async () => {
  let state = 'open';
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push(method);
    if (method === 'PATCH') {
      state = 'closed';
      return json({ number: 15, state: 'closed', merged: false });
    }
    return json({ number: 15, state, merged: false, merged_at: null, head: { sha: SHA } });
  };
  const first = await closePr({ number: 15, token: TOKEN, fetch });
  const second = await closePr({ number: 15, token: TOKEN, fetch });
  assert.deepEqual(first, second);
  assert.equal(calls.filter((m) => m === 'PATCH').length, 1);
});

test('closePr honours forkRepo and keeps the token only in the Authorization header', async () => {
  const gh = closeGithub();
  await closePr(closeInput(gh, { forkRepo: 'me/other' }));
  for (const call of gh.calls) {
    assert.ok(call.url.includes('/repos/me/other/pulls/15'));
    assert.ok(!call.url.includes(TOKEN));
    assert.ok(!String(call.rawBody ?? '').includes(TOKEN));
  }
});

test('closePr rejects github_malformed:pull for a bad GET body', async () => {
  for (const pull of [{ unexpected: true }, [], null]) {
    const gh = closeGithub({ pull });
    await assert.rejects(closePr(closeInput(gh)), { message: 'github_malformed:pull' }, JSON.stringify(pull));
    assert.ok(!gh.calls.some((c) => c.method === 'PATCH'));
  }
});

test('closePr rejects github_http:<status>:pull close when the PATCH fails', async () => {
  for (const status of [422, 429, 502]) {
    const gh = closeGithub({ patch: { status, body: { message: 'Validation Failed' } } });
    await assert.rejects(closePr(closeInput(gh)), { message: `github_http:${status}:pull close` });
    assert.deepEqual(gh.calls.map((c) => c.method), ['GET', 'PATCH']);
  }
});

test('closePr rejects github_http:<status>:pull when the PR cannot be read, with no PATCH', async () => {
  for (const status of [404, 502]) {
    const calls = [];
    const fetch = async (url, init = {}) => {
      calls.push(init.method ?? 'GET');
      return json({ message: 'x' }, status);
    };
    await assert.rejects(closePr({ number: 15, token: TOKEN, fetch }), { message: `github_http:${status}:pull` });
    assert.deepEqual(calls, ['GET']);
  }
});

test('closePr throws TypeError for a bad number or token, without any request', async () => {
  const gh = closeGithub();
  for (const over of [{ number: 0 }, { number: -3 }, { number: 1.5 }, { number: '15' }, { number: undefined }, { token: '' }, { token: undefined }]) {
    await assert.rejects(closePr(closeInput(gh, over)), TypeError, JSON.stringify(over));
  }
  assert.equal(gh.calls.length, 0);
});

test('closePr refuses the upstream repository without any request', async () => {
  const gh = closeGithub();
  await assert.rejects(closePr(closeInput(gh, { forkRepo: 'iamkun/dayjs' })), { message: 'upstream_refused' });
  assert.equal(gh.calls.length, 0);
});

test('closePr propagates github_unauthorized and network failures', async () => {
  await assert.rejects(closePr({ number: 15, token: TOKEN, fetch: async () => json({ message: 'Bad credentials' }, 401) }), {
    message: 'github_unauthorized:401',
  });
  const fetch = async () => {
    throw new Error('down');
  };
  await assert.rejects(closePr({ number: 15, token: TOKEN, fetch }), { message: 'github_network:down' });
});

// ---------- closeStalePr ----------

const STALE_NIGHT = 'night-2026-12-21';
const STALE_BRANCH = `nightshift/${STALE_NIGHT}/issue-1137-test`;
const listed = (over = {}) => ({ number: 12, state: 'open', merged_at: null, head: { sha: SHA, ref: STALE_BRANCH }, ...over });

/** A fake GitHub for closeStalePr: GET /pulls?... answers `list` ({ status, body }); PATCH /pulls/<n> answers `patch`. */
function staleGithub({ list = { status: 200, body: [] }, patch = { status: 200, body: { number: 12, state: 'closed' } } } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const u = new URL(String(url));
    calls.push({ method, url: String(url), pathname: u.pathname, query: u.searchParams, rawBody: init.body, body: init.body ? JSON.parse(init.body) : null });
    const reply = method === 'GET' && u.pathname.endsWith('/pulls') ? list : patch;
    return json(reply.body, reply.status);
  };
  return { fetch, calls, methods: () => calls.map((c) => c.method) };
}

const staleInput = (gh, extra = {}) => ({ issue: 1137, kind: 'test', nightId: STALE_NIGHT, token: TOKEN, fetch: gh.fetch, ...extra });

test('closeStalePr closes the open PR of the issue, kind and night (contract example)', async () => {
  const gh = staleGithub({ list: { status: 200, body: [listed()] } });
  const out = await closeStalePr(staleInput(gh));
  assert.deepEqual(out, { outcome: 'closed', number: 12, branch: STALE_BRANCH, summary: 'closed #12' });
  assert.deepEqual(gh.methods(), ['GET', 'PATCH']);
  const [get, patch] = gh.calls;
  assert.equal(get.pathname, `/repos/${REPO}/pulls`);
  assert.equal(get.query.get('state'), 'open');
  assert.equal(get.query.get('per_page'), '100');
  assert.equal(get.query.get('head'), `Jaisheesh-2006:${STALE_BRANCH}`);
  assert.equal(patch.pathname, `/repos/${REPO}/pulls/12`);
  assert.deepEqual(patch.body, { state: 'closed' });
});

test('closeStalePr with no open PR is none and writes nothing (contract example)', async () => {
  const gh = staleGithub();
  const out = await closeStalePr(staleInput(gh));
  assert.deepEqual(out, { outcome: 'none', number: null, branch: STALE_BRANCH, summary: `none ${STALE_BRANCH}` });
  assert.deepEqual(gh.methods(), ['GET']);
});

test('closeStalePr ignores a listed PR of another branch, or one that is not open', async () => {
  const others = [
    listed({ number: 3, head: { sha: SHA, ref: 'feature/someone-else' } }),
    listed({ number: 4, head: { sha: SHA, ref: `nightshift/${STALE_NIGHT}/issue-1137-fix` } }),
    listed({ number: 5, head: { sha: SHA, ref: `nightshift/${STALE_NIGHT}/issue-113-test` } }),
    listed({ number: 6, head: { sha: SHA, ref: `${STALE_BRANCH}-2` } }),
    listed({ number: 7, state: 'closed' }),
  ];
  const none = staleGithub({ list: { status: 200, body: others } });
  assert.equal((await closeStalePr(staleInput(none))).outcome, 'none');
  assert.deepEqual(none.methods(), ['GET'], 'nothing is closed');

  const one = staleGithub({ list: { status: 200, body: [...others, listed()] } });
  assert.equal((await closeStalePr(staleInput(one))).number, 12);
  assert.deepEqual(one.calls.filter((c) => c.method === 'PATCH').map((c) => c.pathname), [`/repos/${REPO}/pulls/12`]);
});

test('closeStalePr: the kind and the night name the branch', async () => {
  const gh = staleGithub();
  const out = await closeStalePr(staleInput(gh, { kind: 'fix', nightId: 'night-2026-12-22' }));
  assert.equal(out.branch, 'nightshift/night-2026-12-22/issue-1137-fix');
  assert.equal(gh.calls[0].query.get('head'), 'Jaisheesh-2006:nightshift/night-2026-12-22/issue-1137-fix');
});

test('closeStalePr is safe to rerun: the second call finds nothing open', async () => {
  const list = { status: 200, body: [listed()] };
  const gh = staleGithub({ list });
  assert.equal((await closeStalePr(staleInput(gh))).outcome, 'closed');
  list.body = [];
  assert.equal((await closeStalePr(staleInput(gh))).outcome, 'none');
  assert.deepEqual(gh.methods(), ['GET', 'PATCH', 'GET']);
});

test('closeStalePr rejects github_http for a failed list or a failed close', async () => {
  for (const status of [404, 429, 502]) {
    const list = staleGithub({ list: { status, body: { message: 'x' } } });
    await assert.rejects(closeStalePr(staleInput(list)), { message: `github_http:${status}:pulls list` });
    assert.deepEqual(list.methods(), ['GET']);
    const patch = staleGithub({ list: { status: 200, body: [listed()] }, patch: { status, body: null } });
    await assert.rejects(closeStalePr(staleInput(patch)), { message: `github_http:${status}:pull close` });
  }
});

test('closeStalePr rejects github_malformed for a 2xx list that is not an array, or a matching entry with a bad number', async () => {
  for (const body of [{ message: 'x' }, null, 'text']) {
    const gh = staleGithub({ list: { status: 200, body } });
    await assert.rejects(closeStalePr(staleInput(gh)), { message: 'github_malformed:pulls list' }, JSON.stringify(body));
  }
  for (const number of [0, -1, 1.5, '12', null, undefined]) {
    const gh = staleGithub({ list: { status: 200, body: [listed({ number })] } });
    await assert.rejects(closeStalePr(staleInput(gh)), { message: 'github_malformed:pull' }, String(number));
    assert.deepEqual(gh.methods(), ['GET']);
  }
});

test('closeStalePr throws TypeError on bad input and refuses upstream, without any request', async () => {
  const gh = staleGithub();
  for (const over of [{ issue: 0 }, { issue: '1137' }, { kind: 'other' }, { nightId: undefined }, { token: '' }, { fetch: 'no' }]) {
    await assert.rejects(closeStalePr(staleInput(gh, over)), TypeError, JSON.stringify(over));
  }
  await assert.rejects(closeStalePr(staleInput(gh, { nightId: 'a/b' })), { name: 'TypeError', message: 'invalid nightId: a/b' });
  await assert.rejects(closeStalePr(staleInput(gh, { forkRepo: 'iamkun/dayjs' })), { message: 'upstream_refused' });
  assert.equal(gh.calls.length, 0);
});

test('closeStalePr honours forkRepo, keeps the token out of URLs and bodies, and passes on 401 and network errors', async () => {
  const gh = staleGithub({ list: { status: 200, body: [listed()] } });
  await closeStalePr(staleInput(gh, { forkRepo: 'me/other' }));
  assert.equal(gh.calls[0].query.get('head'), `me:${STALE_BRANCH}`);
  for (const call of gh.calls) {
    assert.ok(call.pathname.startsWith('/repos/me/other/pulls'));
    assert.ok(!call.url.includes(TOKEN) && !String(call.rawBody ?? '').includes(TOKEN));
  }
  await assert.rejects(closeStalePr(staleInput({ fetch: async () => json({}, 401) })), { message: 'github_unauthorized:401' });
  const fetch = async () => {
    throw new Error('down');
  };
  await assert.rejects(closeStalePr(staleInput({ fetch })), { message: 'github_network:down' });
});
