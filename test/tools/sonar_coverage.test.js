import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sonarCoverage } from '../../src/tools/sonar_coverage.js';

const TOKEN = 'secret-token-cov';
const PROJECT = 'proj_key';

function authOf(init) {
  const h = init && init.headers;
  if (!h) return undefined;
  if (typeof h.get === 'function') return h.get('authorization');
  const key = Object.keys(h).find((k) => k.toLowerCase() === 'authorization');
  return key ? h[key] : undefined;
}

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const measure = (value) => ({ component: { measures: [{ metric: 'coverage', value }] } });

// responder(isPullRequest, u) → reply
function fake(responder) {
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(String(url));
    calls.push({ url: String(url), u, auth: authOf(init) });
    return responder(u.searchParams.has('pullRequest'), u);
  };
  return { fetch, calls };
}

const run = (f, extra = {}) =>
  sonarCoverage({ projectKey: PROJECT, pullRequest: 12, token: TOKEN, fetch: f.fetch, ...extra });

test('ok: before, after and change', async () => {
  const f = fake((pr) => reply(measure(pr ? '99.3' : '99.1')));
  const r = await run(f);
  assert.deepEqual(r, { outcome: 'ok', before: 99.1, after: 99.3, change: 0.2, reason: null });
});

test('change is rounded to 2 decimals and may be negative', async () => {
  const f = fake((pr) => reply(measure(pr ? '90.1' : '99.4')));
  const r = await run(f);
  assert.equal(r.outcome, 'ok');
  assert.equal(r.change, -9.3);
});

test('two requests: main branch and the pull request, with Bearer header', async () => {
  const f = fake(() => reply(measure('50')));
  await run(f);
  assert.equal(f.calls.length, 2);
  const withPr = f.calls.filter((c) => c.u.searchParams.has('pullRequest'));
  const without = f.calls.filter((c) => !c.u.searchParams.has('pullRequest'));
  assert.equal(withPr.length, 1);
  assert.equal(without.length, 1);
  assert.equal(withPr[0].u.searchParams.get('pullRequest'), '12');
  for (const c of f.calls) {
    assert.equal(c.u.origin, 'https://sonarcloud.io');
    assert.equal(c.u.pathname, '/api/measures/component');
    assert.equal(c.u.searchParams.get('component'), PROJECT);
    assert.equal(c.u.searchParams.get('metricKeys'), 'coverage');
    assert.equal(c.auth, `Bearer ${TOKEN}`);
    assert.ok(!c.url.includes(TOKEN));
  }
});

test('baseUrl is honoured', async () => {
  const f = fake(() => reply(measure('50')));
  await run(f, { baseUrl: 'http://sonar.local:9000/' });
  assert.ok(f.calls.every((c) => c.u.origin === 'http://sonar.local:9000'));
});

test('after:http_404 when the PR is not analysed', async () => {
  const f = fake((pr) => (pr ? reply({}, 404) : reply(measure('99.1'))));
  const r = await run(f);
  assert.deepEqual(r, { outcome: 'unavailable', before: 99.1, after: null, change: null, reason: 'after:http_404' });
});

test('before:http_500 when main branch fails', async () => {
  const f = fake((pr) => (pr ? reply(measure('99.3')) : reply({}, 500)));
  const r = await run(f);
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.before, null);
  assert.equal(r.after, 99.3);
  assert.equal(r.change, null);
  assert.equal(r.reason, 'before:http_500');
});

test('the before reason wins when both are missing', async () => {
  const f = fake(() => reply({}, 404));
  const r = await run(f);
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.before, null);
  assert.equal(r.after, null);
  assert.equal(r.reason, 'before:http_404');
});

test('malformed when the body has no component.measures', async () => {
  const f = fake((pr) => (pr ? reply({ component: {} }) : reply(measure('10'))));
  const r = await run(f);
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'after:malformed');
  assert.equal(r.before, 10);
});

test('no_coverage when the measure is absent', async () => {
  const f = fake((pr) => (pr ? reply({ component: { measures: [] } }) : reply(measure('10'))));
  const r = await run(f);
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'after:no_coverage');
  assert.equal(r.after, null);
});

test('no_coverage when the measure is not a number', async () => {
  const f = fake((pr) => reply(measure(pr ? 'abc' : '10')));
  const r = await run(f);
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'after:no_coverage');
});

test('network failure is reported without the token', async () => {
  const fetch = async () => {
    throw new Error('offline');
  };
  const r = await sonarCoverage({ projectKey: PROJECT, pullRequest: 1, token: TOKEN, fetch });
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'before:network:offline');
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('bad input throws TypeError', async () => {
  const f = fake(() => reply(measure('1')));
  const base = { projectKey: PROJECT, pullRequest: 12, token: TOKEN, fetch: f.fetch };
  const bad = [
    { projectKey: 'a b' },
    { token: '' },
    { fetch: 'x' },
    { baseUrl: 'ftp://x' },
    { pullRequest: 0 },
    { pullRequest: -3 },
    { pullRequest: 1.5 },
    { pullRequest: '12' },
  ];
  for (const patch of bad) {
    await assert.rejects(sonarCoverage({ ...base, ...patch }), TypeError, JSON.stringify(patch));
  }
  assert.equal(f.calls.length, 0);
});
