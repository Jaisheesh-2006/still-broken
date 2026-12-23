import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeCondition, failedConditions, sonarGate } from '../../src/tools/sonar_gate.js';
import { FORK_PROJECT_KEY } from '../../src/tools/sonar_api.js';

const TOKEN = 'secret-token-xyz';
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);

function authOf(init) {
  const h = init && init.headers;
  if (!h) return undefined;
  if (typeof h.get === 'function') return h.get('authorization');
  const key = Object.keys(h).find((k) => k.toLowerCase() === 'authorization');
  return key ? h[key] : undefined;
}

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const prList = (sha = SHA, key = '12') => ({ pullRequests: [{ key, commit: { sha } }] });
const status = (s, conditions = []) => ({ projectStatus: { status: s, conditions } });
const rawIssue = (n, extra = {}) => ({
  key: `K${n}`,
  rule: 'javascript:S2699',
  severity: 'MAJOR',
  component: `${FORK_PROJECT_KEY}:test/nightshift/issue-4.test.js`,
  line: 3,
  message: 'Add at least one assertion',
  ...extra,
});

// A scripted server. `routes` maps a path to a function (callIndex) => reply object or throws.
function harness(routes, { timeoutMs, intervalMs = 1000 } = {}) {
  const calls = [];
  const counts = {};
  let clock = 0;
  const sleeps = [];
  const fetch = async (url, init) => {
    const u = new URL(String(url));
    calls.push({ url: String(url), u, auth: authOf(init) });
    const n = (counts[u.pathname] = (counts[u.pathname] ?? 0) + 1);
    const route = routes[u.pathname];
    if (!route) throw new Error(`unexpected path ${u.pathname}`);
    return route(n, u);
  };
  const input = {
    projectKey: FORK_PROJECT_KEY,
    pullRequest: 12,
    headSha: SHA,
    token: TOKEN,
    fetch,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    intervalMs,
  };
  if (timeoutMs !== undefined) input.timeoutMs = timeoutMs;
  return { input, calls, sleeps, counts };
}

const PR = '/api/project_pull_requests/list';
const GATE = '/api/qualitygates/project_status';
const ISSUES = '/api/issues/search';

function happy(gate, issues = [], extra = {}) {
  return {
    [PR]: () => reply(prList()),
    [GATE]: () => reply(gate),
    [ISSUES]: () => reply({ issues, ...extra }),
  };
}

test('passed: gate OK and no open issues', async () => {
  const h = harness(happy(status('OK')));
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.reason, 'ok');
  assert.equal(r.gateStatus, 'OK');
  assert.equal(r.analysedSha, SHA);
  assert.deepEqual(r.issues, []);
  assert.equal(r.issueCount, 0);
  assert.equal(r.polls, 1);
  assert.equal(r.lastNote, null);
  assert.equal(r.summary, 'passed');
});

test('requests carry the expected URLs, a Bearer header and never the token in a URL', async () => {
  const h = harness(happy(status('OK')));
  await sonarGate(h.input);
  assert.equal(h.calls.length, 3);
  const [pr, gate, issues] = h.calls;
  assert.equal(pr.u.origin, 'https://sonarcloud.io');
  assert.equal(pr.u.pathname, PR);
  assert.equal(pr.u.searchParams.get('project'), FORK_PROJECT_KEY);
  assert.equal(gate.u.pathname, GATE);
  assert.equal(gate.u.searchParams.get('projectKey'), FORK_PROJECT_KEY);
  assert.equal(gate.u.searchParams.get('pullRequest'), '12');
  assert.equal(issues.u.pathname, ISSUES);
  assert.equal(issues.u.searchParams.get('componentKeys'), FORK_PROJECT_KEY);
  assert.equal(issues.u.searchParams.get('pullRequest'), '12');
  assert.equal(issues.u.searchParams.get('issueStatuses'), 'OPEN');
  assert.equal(issues.u.searchParams.get('ps'), '100');
  for (const c of h.calls) {
    assert.equal(c.auth, `Bearer ${TOKEN}`);
    assert.ok(!c.url.includes(TOKEN));
  }
});

test('a custom baseUrl is used', async () => {
  const h = harness(happy(status('OK')));
  h.input.baseUrl = 'http://sonar.local:9000/';
  await sonarGate(h.input);
  assert.ok(h.calls.every((c) => c.u.origin === 'http://sonar.local:9000'));
});

test('failed not_computed when the status is NONE', async () => {
  const r = await sonarGate(harness(happy(status('NONE'))).input);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.reason, 'not_computed');
  assert.ok(r.summary.startsWith('failed not_computed'));
});

test('failed not_computed when the status is missing', async () => {
  const r = await sonarGate(harness(happy({ projectStatus: {} })).input);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.reason, 'not_computed');
});

test('failed gate_error with conditions passed through', async () => {
  const conditions = [
    { metricKey: 'new_coverage', comparator: 'LT', status: 'ERROR', actualValue: '10', errorThreshold: '80' },
  ];
  const r = await sonarGate(harness(happy(status('ERROR', conditions))).input);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.reason, 'gate_error');
  assert.equal(r.gateStatus, 'ERROR');
  assert.equal(r.conditions.length, 1);
  assert.equal(r.conditions[0].metric, 'new_coverage');
  assert.equal(r.conditions[0].status, 'ERROR');
  assert.equal(r.conditions[0].actual, '10');
  assert.equal(r.conditions[0].threshold, '80');
});

test('failed gate_warn', async () => {
  const r = await sonarGate(harness(happy(status('WARN'))).input);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.reason, 'gate_warn');
});

test('failed new_issues when the gate is OK but an issue is open', async () => {
  const r = await sonarGate(harness(happy(status('OK'), [rawIssue(1)])).input);
  assert.equal(r.outcome, 'failed');
  assert.equal(r.reason, 'new_issues');
  assert.equal(r.gateStatus, 'OK');
  assert.equal(r.issues.length, 1);
  assert.deepEqual(r.issues[0], {
    key: 'K1',
    rule: 'javascript:S2699',
    severity: 'MAJOR',
    file: 'test/nightshift/issue-4.test.js',
    line: 3,
    message: 'Add at least one assertion',
  });
  assert.equal(r.issueCount, 1);
  assert.equal(r.summary, 'failed new_issues: javascript:S2699@test/nightshift/issue-4.test.js:3');
});

test('gate error wins over open issues', async () => {
  const r = await sonarGate(harness(happy(status('ERROR'), [rawIssue(1)])).input);
  assert.equal(r.reason, 'gate_error');
});

test('not_computed wins over open issues', async () => {
  const r = await sonarGate(harness(happy(status('NONE'), [rawIssue(1)])).input);
  assert.equal(r.reason, 'not_computed');
});

test('summary lists the rules of the first 5 issues only', async () => {
  const issues = [1, 2, 3, 4, 5, 6, 7].map((n) => rawIssue(n, { rule: `r:S${n}`, line: n }));
  const r = await sonarGate(harness(happy(status('OK'), issues)).input);
  const body = r.summary.slice('failed new_issues: '.length);
  assert.equal(body.split(', ').length, 5);
  assert.ok(r.summary.includes('r:S5@'));
  assert.ok(!r.summary.includes('r:S6@'));
});

test('issueCount prefers paging.total, then total, then issues.length', async () => {
  const one = [rawIssue(1)];
  const a = await sonarGate(harness(happy(status('OK'), one, { paging: { total: 250 }, total: 7 })).input);
  assert.equal(a.issueCount, 250);
  const b = await sonarGate(harness(happy(status('OK'), one, { total: 7 })).input);
  assert.equal(b.issueCount, 7);
  const c = await sonarGate(harness(happy(status('OK'), one)).input);
  assert.equal(c.issueCount, 1);
});

test('issues are capped at 100 and messages clipped to 300 characters', async () => {
  const many = Array.from({ length: 120 }, (_, i) => rawIssue(i, { message: 'x'.repeat(500) }));
  const r = await sonarGate(harness(happy(status('OK'), many)).input);
  assert.ok(r.issues.length <= 100);
  assert.ok(r.issues.every((i) => i.message.length <= 300));
  assert.equal(r.outcome, 'failed');
});

test('malformed issue items are dropped', async () => {
  const r = await sonarGate(harness(happy(status('OK'), [{ nope: true }, rawIssue(2)])).input);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].key, 'K2');
});

test('polls past a PR list without the PR, then passes', async () => {
  const h = harness({
    ...happy(status('OK')),
    [PR]: (n) => reply(n === 1 ? { pullRequests: [] } : prList()),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
  assert.deepEqual(h.sleeps, [1000]);
  assert.equal(r.lastNote, null);
});

test('polls past a PR analysed at another commit', async () => {
  const h = harness({
    ...happy(status('OK')),
    [PR]: (n) => reply(n === 1 ? prList(OTHER_SHA) : prList()),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
  assert.equal(h.counts[GATE], 1);
});

test('polls past a PR entry without a commit', async () => {
  const h = harness({
    ...happy(status('OK')),
    [PR]: (n) => reply(n === 1 ? { pullRequests: [{ key: '12' }] } : prList()),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
});

test('picks the PR entry whose key matches', async () => {
  const h = harness({
    ...happy(status('OK')),
    [PR]: () => reply({ pullRequests: [{ key: '1', commit: { sha: OTHER_SHA } }, { key: '12', commit: { sha: SHA } }] }),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 1);
});

test('polls past HTTP 502', async () => {
  const h = harness({
    ...happy(status('OK')),
    [PR]: (n) => (n === 1 ? reply({}, 502) : reply(prList())),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
});

test('polls past a network rejection', async () => {
  const h = harness({
    ...happy(status('OK')),
    [PR]: (n) => {
      if (n === 1) throw new Error('socket hang up');
      return reply(prList());
    },
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
});

test('polls past a failing gate-status request', async () => {
  const h = harness({
    ...happy(status('OK')),
    [GATE]: (n) => (n === 1 ? reply({}, 500) : reply(status('OK'))),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
});

test('polls past a failing issues request', async () => {
  const h = harness({
    ...happy(status('OK')),
    [ISSUES]: (n) => (n === 1 ? reply({}, 503) : reply({ issues: [] })),
  });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.polls, 2);
});

test('timeout when the PR is never analysed', async () => {
  const h = harness({ [PR]: () => reply({ pullRequests: [] }) }, { timeoutMs: 3500 });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'timeout');
  assert.equal(r.reason, 'timeout');
  assert.equal(r.gateStatus, null);
  assert.deepEqual(r.issues, []);
  assert.equal(r.lastNote, 'pr_not_analysed');
  assert.equal(r.summary, 'timeout pr_not_analysed');
  assert.ok(r.polls >= 2);
  assert.ok(h.sleeps.every((ms) => ms === 1000));
});

test('timeout with the other commit in lastNote', async () => {
  const h = harness({ [PR]: () => reply(prList(OTHER_SHA)) }, { timeoutMs: 2000 });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'timeout');
  assert.equal(r.lastNote, `analysed_other_commit:${OTHER_SHA.slice(0, 12)}`);
  assert.equal(r.summary, `timeout ${r.lastNote}`);
});

test('timeout with an HTTP error in lastNote', async () => {
  const h = harness({ [PR]: () => reply({}, 502) }, { timeoutMs: 2000 });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'timeout');
  assert.equal(r.lastNote, 'pr_list:http_502');
});

test('timeout stops once now() - start >= timeoutMs', async () => {
  const h = harness({ [PR]: () => reply({ pullRequests: [] }) }, { timeoutMs: 1000 });
  const r = await sonarGate(h.input);
  assert.equal(r.outcome, 'timeout');
  assert.ok(r.polls <= 2);
});

test('401 throws sonar_unauthorized:401', async () => {
  const h = harness({ [PR]: () => reply({}, 401) });
  await assert.rejects(sonarGate(h.input), { message: 'sonar_unauthorized:401' });
});

test('403 throws sonar_unauthorized:403', async () => {
  const h = harness({ [PR]: () => reply({}, 403) });
  await assert.rejects(sonarGate(h.input), { message: 'sonar_unauthorized:403' });
});

test('401 on a later request also throws', async () => {
  const h = harness({ ...happy(status('OK')), [GATE]: () => reply({}, 401) });
  await assert.rejects(sonarGate(h.input), { message: 'sonar_unauthorized:401' });
});

test('an unauthorized error never contains the token', async () => {
  const h = harness({ [PR]: () => reply({}, 401) });
  await assert.rejects(sonarGate(h.input), (err) => {
    assert.ok(!String(err.message).includes(TOKEN));
    return true;
  });
});

test('pullRequests not an array throws sonar_malformed', async () => {
  const h = harness({ [PR]: () => reply({ pullRequests: 'x' }) });
  await assert.rejects(sonarGate(h.input), (err) => {
    assert.match(err.message, /^sonar_malformed:/);
    return true;
  });
});

test('issues not an array throws sonar_malformed', async () => {
  const h = harness({ ...happy(status('OK')), [ISSUES]: () => reply({ issues: {} }) });
  await assert.rejects(sonarGate(h.input), (err) => {
    assert.match(err.message, /^sonar_malformed:/);
    return true;
  });
});

test('bad input throws TypeError', async () => {
  const base = harness(happy(status('OK'))).input;
  const bad = [
    { projectKey: 'a b' },
    { token: '' },
    { fetch: 5 },
    { pullRequest: 0 },
    { pullRequest: 1.5 },
    { pullRequest: '12' },
    { headSha: 'abc' },
    { headSha: 'A'.repeat(40) },
    { now: 5 },
    { sleep: 5 },
    { timeoutMs: 0 },
    { timeoutMs: 1.5 },
    { intervalMs: -1 },
    { baseUrl: 'ftp://x' },
  ];
  for (const patch of bad) {
    await assert.rejects(sonarGate({ ...base, ...patch }), TypeError, JSON.stringify(patch));
  }
});

// ---------- failedConditions ----------

const cond = (metric, condStatus, actual = '1', threshold = '0') => ({ metric, status: condStatus, actual, threshold });

test('failedConditions: the contract example', () => {
  assert.deepEqual(
    failedConditions([
      { metric: 'new_coverage', status: 'ERROR', actual: '0.0', threshold: '80' },
      { metric: 'new_violations', status: 'OK', actual: '0', threshold: '0' },
    ]),
    [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }],
  );
});

test('failedConditions: ERROR and WARN are kept in order; OK, NONE and other statuses are dropped', () => {
  const input = [
    cond('a', 'OK'),
    cond('b', 'WARN', '3', '1'),
    cond('c', 'NONE'),
    cond('d', 'ERROR', '0.0', '80'),
    cond('e', 'error'),
    cond('f', undefined),
    cond('g', 'FAILED'),
  ];
  assert.deepEqual(failedConditions(input), [
    { metric: 'b', actual: '3', threshold: '1' },
    { metric: 'd', actual: '0.0', threshold: '80' },
  ]);
});

test('failedConditions: an entry without a non-empty string metric is dropped', () => {
  const input = [
    { status: 'ERROR', actual: '1', threshold: '0' },
    cond('', 'ERROR'),
    cond(5, 'ERROR'),
    cond(null, 'ERROR'),
    cond('kept', 'ERROR'),
  ];
  assert.deepEqual(failedConditions(input), [{ metric: 'kept', actual: '1', threshold: '0' }]);
});

test('failedConditions: an entry that is not an object is dropped', () => {
  assert.deepEqual(failedConditions([null, 'ERROR', 7, cond('kept', 'ERROR')]), [{ metric: 'kept', actual: '1', threshold: '0' }]);
});

test('failedConditions: anything that is not an array counts as []', () => {
  for (const value of [undefined, null, 'ERROR', 5, {}, { metric: 'new_coverage', status: 'ERROR' }]) {
    assert.deepEqual(failedConditions(value), [], String(value));
  }
  assert.deepEqual(failedConditions([]), []);
});

test('failedConditions: a missing or non-string actual or threshold is null', () => {
  assert.deepEqual(
    failedConditions([
      { metric: 'a', status: 'ERROR' },
      { metric: 'b', status: 'ERROR', actual: 0, threshold: 80 },
      { metric: 'c', status: 'WARN', actual: null, threshold: null },
      { metric: 'd', status: 'ERROR', actual: { v: 1 }, threshold: ['80'] },
    ]),
    [
      { metric: 'a', actual: null, threshold: null },
      { metric: 'b', actual: null, threshold: null },
      { metric: 'c', actual: null, threshold: null },
      { metric: 'd', actual: null, threshold: null },
    ],
  );
});

test('failedConditions: at most the first 10 failed entries', () => {
  const input = [cond('ok-first', 'OK')];
  for (let i = 0; i < 12; i += 1) input.push(cond(`m${i}`, i % 2 ? 'WARN' : 'ERROR'));
  const out = failedConditions(input);
  assert.equal(out.length, 10);
  assert.deepEqual(out.map((c) => c.metric), ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9']);
});

test('failedConditions: metric is cut to 80 characters, actual and threshold to 40', () => {
  const metric = 'm'.repeat(200);
  const actual = 'a'.repeat(100);
  const threshold = 't'.repeat(41);
  const [out] = failedConditions([{ metric, status: 'ERROR', actual, threshold }]);
  assert.equal(out.metric.length, 80);
  assert.ok(metric.startsWith(out.metric.slice(0, 79)));
  assert.equal(out.actual.length, 40);
  assert.ok(actual.startsWith(out.actual.slice(0, 39)));
  assert.equal(out.threshold.length, 40);
  assert.ok(threshold.startsWith(out.threshold.slice(0, 39)));
  const [exact] = failedConditions([{ metric: 'm'.repeat(80), status: 'ERROR', actual: 'a'.repeat(40), threshold: 't'.repeat(40) }]);
  assert.deepEqual(exact, { metric: 'm'.repeat(80), actual: 'a'.repeat(40), threshold: 't'.repeat(40) });
});

test('failedConditions: whitespace in actual and threshold is collapsed', () => {
  const [out] = failedConditions([{ metric: 'new_coverage', status: 'ERROR', actual: '0.0  \n\t%', threshold: '8\r\n0' }]);
  assert.deepEqual(out, { metric: 'new_coverage', actual: '0.0 %', threshold: '8 0' });
});

test('failedConditions: plain JSON with only metric, actual and threshold; the input is left alone', () => {
  const input = [{ metric: 'new_coverage', status: 'ERROR', actual: '0.0', threshold: '80', extra: 'x' }];
  const before = structuredClone(input);
  const out = failedConditions(input);
  assert.deepEqual(out, JSON.parse(JSON.stringify(out)));
  assert.deepEqual(Object.keys(out[0]).sort(), ['actual', 'metric', 'threshold']);
  assert.deepEqual(input, before);
});

test('failedConditions reads sonarGate\'s conditions', async () => {
  const h = harness(happy(status('ERROR', [
    { metricKey: 'new_coverage', status: 'ERROR', actualValue: '0.0', errorThreshold: '80' },
    { metricKey: 'new_violations', status: 'OK', actualValue: '0', errorThreshold: '0' },
  ])));
  const result = await sonarGate(h.input);
  assert.deepEqual(failedConditions(result.conditions), [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }]);
});

// ---------- describeCondition ----------

test('describeCondition: the contract examples', () => {
  assert.equal(describeCondition({ metric: 'new_coverage', actual: '0.0', threshold: '80' }), 'new_coverage 0.0 (needs 80)');
  assert.equal(describeCondition({ metric: 'new_coverage', actual: null, threshold: null }), 'new_coverage not computed');
});

test('describeCondition: without a threshold there is no "(needs ...)"', () => {
  assert.equal(describeCondition({ metric: 'new_violations', actual: '3', threshold: null }), 'new_violations 3');
  assert.equal(describeCondition({ metric: 'new_violations', actual: '3' }), 'new_violations 3');
});

test('describeCondition: a null or missing actual is "not computed", the threshold still shown', () => {
  assert.equal(describeCondition({ metric: 'new_coverage', actual: null, threshold: '80' }), 'new_coverage not computed (needs 80)');
  assert.equal(describeCondition({ metric: 'new_coverage', threshold: '80' }), 'new_coverage not computed (needs 80)');
  assert.equal(describeCondition({ metric: 'new_coverage' }), 'new_coverage not computed');
});

test('describeCondition: whitespace is collapsed', () => {
  assert.equal(describeCondition({ metric: 'new_coverage', actual: '0.0 \n %', threshold: '8\t\t0' }), 'new_coverage 0.0 % (needs 8 0)');
});
