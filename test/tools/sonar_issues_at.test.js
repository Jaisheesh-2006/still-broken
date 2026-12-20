import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sonarIssuesAt } from '../../src/tools/sonar_issues_at.js';

const TOKEN = 'secret-token-abc';
const PROJECT = 'proj_key';
const FILE = 'src/plugin/timezone/index.js';

function authOf(init) {
  const h = init && init.headers;
  if (!h) return undefined;
  if (typeof h.get === 'function') return h.get('authorization');
  const key = Object.keys(h).find((k) => k.toLowerCase() === 'authorization');
  return key ? h[key] : undefined;
}

const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

function fake(responder) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), u: new URL(String(url)), auth: authOf(init) });
    return responder(calls.length);
  };
  return { fetch, calls };
}

const raw = (n, line, extra = {}) => ({
  key: `K${n}`,
  rule: 'javascript:S3776',
  severity: 'CRITICAL',
  component: `${PROJECT}:${FILE}`,
  line,
  message: `msg ${n}`,
  ...extra,
});

const run = (f, extra = {}) =>
  sonarIssuesAt({ projectKey: PROJECT, file: FILE, lines: [42], token: TOKEN, fetch: f.fetch, ...extra });

test('found: an issue on one of the lines', async () => {
  const f = fake(() => reply({ issues: [raw(1, 42), raw(2, 99)] }));
  const r = await run(f);
  assert.equal(r.outcome, 'found');
  assert.equal(r.file, FILE);
  assert.deepEqual(r.lines, [42]);
  assert.equal(r.reason, null);
  assert.equal(r.issues.length, 1);
  assert.equal(r.issues[0].key, 'K1');
  assert.equal(r.issues[0].rule, 'javascript:S3776');
  assert.equal(r.issues[0].line, 42);
  assert.equal(r.issues[0].file, FILE);
});

test('request URL, Bearer header and no token in the URL', async () => {
  const f = fake(() => reply({ issues: [] }));
  await run(f);
  assert.equal(f.calls.length, 1);
  const { u, auth, url } = f.calls[0];
  assert.equal(u.origin, 'https://sonarcloud.io');
  assert.equal(u.pathname, '/api/issues/search');
  assert.equal(u.searchParams.get('componentKeys'), `${PROJECT}:${FILE}`);
  assert.equal(u.searchParams.get('issueStatuses'), 'OPEN,CONFIRMED,ACCEPTED,FIXED');
  assert.equal(u.searchParams.get('ps'), '500');
  assert.equal(u.searchParams.has('branch'), false);
  assert.equal(auth, `Bearer ${TOKEN}`);
  assert.ok(!url.includes(TOKEN));
});

test('branch is sent when given', async () => {
  const f = fake(() => reply({ issues: [] }));
  await run(f, { branch: 'dev' });
  assert.equal(f.calls[0].u.searchParams.get('branch'), 'dev');
});

test('baseUrl is honoured', async () => {
  const f = fake(() => reply({ issues: [] }));
  await run(f, { baseUrl: 'http://sonar.local:9000' });
  assert.equal(f.calls[0].u.origin, 'http://sonar.local:9000');
});

test('none: no issue on the lines', async () => {
  const f = fake(() => reply({ issues: [raw(1, 10)] }));
  const r = await run(f);
  assert.equal(r.outcome, 'none');
  assert.deepEqual(r.issues, []);
  assert.equal(r.reason, null);
});

test('none: empty issues array', async () => {
  const r = await run(fake(() => reply({ issues: [] })));
  assert.equal(r.outcome, 'none');
  assert.equal(r.reason, null);
});

test('an issue without line matches by textRange.startLine', async () => {
  const issue = raw(1, undefined, { textRange: { startLine: 42, endLine: 45 } });
  delete issue.line;
  const r = await run(fake(() => reply({ issues: [issue] })));
  assert.equal(r.outcome, 'found');
  assert.equal(r.issues.length, 1);
});

test('lines are returned sorted and distinct', async () => {
  const r = await run(fake(() => reply({ issues: [] })), { lines: [9, 3, 9, 5] });
  assert.deepEqual(r.lines, [3, 5, 9]);
});

test('multiple lines: matches any of them', async () => {
  const f = fake(() => reply({ issues: [raw(1, 3), raw(2, 5), raw(3, 6)] }));
  const r = await run(f, { lines: [5, 3] });
  assert.equal(r.outcome, 'found');
  assert.deepEqual(r.issues.map((i) => i.key).sort(), ['K1', 'K2']);
});

test('unavailable with http_404', async () => {
  const r = await run(fake(() => reply({}, 404)));
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'http_404');
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.lines, [42]);
});

test('unavailable with a network failure, without the token', async () => {
  const r = await run(
    fake(() => {
      throw new Error('offline');
    }),
  );
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'network:offline');
  assert.ok(!JSON.stringify(r).includes(TOKEN));
});

test('unavailable with malformed when issues is not an array', async () => {
  const r = await run(fake(() => reply({ total: 0 })));
  assert.equal(r.outcome, 'unavailable');
  assert.equal(r.reason, 'malformed');
});

test('bad input throws TypeError', async () => {
  const f = fake(() => reply({ issues: [] }));
  const base = { projectKey: PROJECT, file: FILE, lines: [1], token: TOKEN, fetch: f.fetch };
  const bad = [
    { projectKey: 'a b' },
    { token: '' },
    { fetch: 'x' },
    { baseUrl: 'ftp://x' },
    { file: '' },
    { file: '/abs/path.js' },
    { file: 'src/../secret.js' },
    { file: 5 },
    { lines: [] },
    { lines: [0] },
    { lines: [-1] },
    { lines: [1.5] },
    { lines: ['1'] },
    { lines: 3 },
    { branch: 5 },
  ];
  for (const patch of bad) {
    await assert.rejects(sonarIssuesAt({ ...base, ...patch }), TypeError, JSON.stringify(patch));
  }
  assert.equal(f.calls.length, 0);
});
