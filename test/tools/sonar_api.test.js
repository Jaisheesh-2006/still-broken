import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SONAR_BASE_URL,
  FORK_PROJECT_KEY,
  checkSonarInput,
  sonarGet,
  fileOfComponent,
  toIssue,
} from '../../src/tools/sonar_api.js';

const TOKEN = 'secret-token-123';

function authOf(init) {
  const h = init && init.headers;
  if (!h) return undefined;
  if (typeof h.get === 'function') return h.get('authorization');
  const key = Object.keys(h).find((k) => k.toLowerCase() === 'authorization');
  return key ? h[key] : undefined;
}

function recorder(responder) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init, auth: authOf(init) });
    return responder(String(url), init);
  };
  return { fetch, calls };
}

const okReply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('constants', () => {
  assert.equal(SONAR_BASE_URL, 'https://sonarcloud.io');
  assert.equal(FORK_PROJECT_KEY, 'Jaisheesh-2006_dayjs-nightshift');
});

test('checkSonarInput applies the default baseUrl', () => {
  const fetch = async () => okReply({});
  const out = checkSonarInput({ projectKey: 'a_b', token: 't', fetch });
  assert.deepEqual(out, { projectKey: 'a_b', token: 't', fetch, baseUrl: 'https://sonarcloud.io' });
});

test('checkSonarInput strips a trailing slash from baseUrl', () => {
  const fetch = async () => okReply({});
  const out = checkSonarInput({ projectKey: 'a', token: 't', fetch, baseUrl: 'http://localhost:9000/' });
  assert.equal(out.baseUrl, 'http://localhost:9000');
});

test('checkSonarInput accepts the allowed project key characters', () => {
  const fetch = async () => okReply({});
  const out = checkSonarInput({ projectKey: 'Ab1_.:-x', token: 't', fetch });
  assert.equal(out.projectKey, 'Ab1_.:-x');
});

test('checkSonarInput rejects bad project keys', () => {
  const fetch = async () => okReply({});
  for (const projectKey of ['', 'a b', 'a/b', 'a&b', 'a?b', 5, undefined]) {
    assert.throws(() => checkSonarInput({ projectKey, token: 't', fetch }), TypeError, String(projectKey));
  }
});

test('checkSonarInput rejects bad tokens', () => {
  const fetch = async () => okReply({});
  for (const token of ['', 5, undefined, null]) {
    assert.throws(() => checkSonarInput({ projectKey: 'a', token, fetch }), TypeError, String(token));
  }
});

test('checkSonarInput rejects a non-function fetch', () => {
  assert.throws(() => checkSonarInput({ projectKey: 'a', token: 't', fetch: 'nope' }), TypeError);
  assert.throws(() => checkSonarInput({ projectKey: 'a', token: 't' }), TypeError);
});

test('checkSonarInput rejects a baseUrl that is not http(s)', () => {
  const fetch = async () => okReply({});
  for (const baseUrl of ['ftp://x.org', 'not a url', 'sonarcloud.io', 5]) {
    assert.throws(() => checkSonarInput({ projectKey: 'a', token: 't', fetch, baseUrl }), TypeError, String(baseUrl));
  }
});

test('sonarGet returns the body of a 2xx JSON object and sends a Bearer header', async () => {
  const { fetch, calls } = recorder(() => okReply({ issues: [] }));
  const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
  const result = await sonarGet(api, '/api/issues/search', { componentKeys: 'k', pullRequest: 4 });
  assert.deepEqual(result, { ok: true, status: 200, body: { issues: [] } });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.origin, 'https://sonarcloud.io');
  assert.equal(url.pathname, '/api/issues/search');
  assert.equal(url.searchParams.get('componentKeys'), 'k');
  assert.equal(url.searchParams.get('pullRequest'), '4');
  assert.equal(calls[0].auth, `Bearer ${TOKEN}`);
  assert.ok(!calls[0].url.includes(TOKEN));
});

test('sonarGet leaves out undefined params', async () => {
  const { fetch, calls } = recorder(() => okReply({}));
  const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
  await sonarGet(api, '/api/x', { a: '1', b: undefined });
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('a'), '1');
  assert.equal(url.searchParams.has('b'), false);
});

test('sonarGet encodes param values', async () => {
  const { fetch, calls } = recorder(() => okReply({}));
  const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
  await sonarGet(api, '/api/x', { componentKeys: 'k:src/a b.js' });
  assert.equal(new URL(calls[0].url).searchParams.get('componentKeys'), 'k:src/a b.js');
});

test('sonarGet turns a rejected fetch into network:<message> without the token', async () => {
  const { fetch } = recorder(() => {
    throw new Error('boom');
  });
  const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
  const result = await sonarGet(api, '/api/x', {});
  assert.deepEqual(result, { ok: false, status: null, error: 'network:boom' });
  assert.ok(!JSON.stringify(result).includes(TOKEN));
});

test('sonarGet turns a non-2xx status into http_<status>', async () => {
  for (const status of [401, 404, 502]) {
    const { fetch } = recorder(() => okReply({ errors: [] }, status));
    const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
    const result = await sonarGet(api, '/api/x', {});
    assert.deepEqual(result, { ok: false, status, error: `http_${status}` });
  }
});

test('sonarGet reports not_json for a 2xx body that is not an object', async () => {
  for (const body of [null, 'text', 5, [1, 2]]) {
    const { fetch } = recorder(() => okReply(body));
    const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
    const result = await sonarGet(api, '/api/x', {});
    assert.equal(result.ok, false, JSON.stringify(body));
    assert.equal(result.error, 'not_json');
  }
});

test('sonarGet reports not_json when json() rejects', async () => {
  const { fetch } = recorder(() => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError('bad json');
    },
  }));
  const api = checkSonarInput({ projectKey: 'k', token: TOKEN, fetch });
  const result = await sonarGet(api, '/api/x', {});
  assert.equal(result.ok, false);
  assert.equal(result.error, 'not_json');
});

test('fileOfComponent strips the project part', () => {
  assert.equal(fileOfComponent('proj:src/a.js'), 'src/a.js');
});

test('fileOfComponent returns the key when it has no colon', () => {
  assert.equal(fileOfComponent('src/a.js'), 'src/a.js');
});

test('toIssue maps a raw issue to the plain view', () => {
  const raw = {
    key: 'AX1',
    rule: 'javascript:S2699',
    severity: 'MAJOR',
    component: 'proj:test/a.test.js',
    line: 3,
    message: 'Add an assertion',
  };
  assert.deepEqual(toIssue(raw), {
    key: 'AX1',
    rule: 'javascript:S2699',
    severity: 'MAJOR',
    file: 'test/a.test.js',
    line: 3,
    message: 'Add an assertion',
  });
});

test('toIssue gives null severity and line when missing', () => {
  const issue = toIssue({ key: 'K', rule: 'r', component: 'p:f.js', message: 'm' });
  assert.equal(issue.severity, null);
  assert.equal(issue.line, null);
  assert.equal(issue.file, 'f.js');
});

test('toIssue returns null for malformed items', () => {
  assert.equal(toIssue({ rule: 'r', component: 'p:f' }), null);
  assert.equal(toIssue({ key: 'k', component: 'p:f' }), null);
  assert.equal(toIssue({ key: 'k', rule: 'r' }), null);
  assert.equal(toIssue({ key: 5, rule: 'r', component: 'p:f' }), null);
});
