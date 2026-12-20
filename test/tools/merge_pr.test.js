import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ciState, closePr, mergeRegressionPr } from '../../src/tools/merge_pr.js';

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

test('mergeRegressionPr refuses when 200 but merged is not true', async () => {
  const gh = fakeGithub({ merge: { status: 200, body: { merged: false, message: 'nope' } } });
  const out = await mergeRegressionPr(input(gh));
  assert.equal(out.outcome, 'refused');
  assert.equal(out.reason, 'merge_200');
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

test('closePr rejects github_malformed:pull close when the PATCH fails', async () => {
  const gh = closeGithub({ patch: { status: 422, body: { message: 'Validation Failed' } } });
  await assert.rejects(closePr(closeInput(gh)), { message: 'github_malformed:pull close' });
  assert.deepEqual(gh.calls.map((c) => c.method), ['GET', 'PATCH']);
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
