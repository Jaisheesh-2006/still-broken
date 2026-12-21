import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FORK_REPO,
  FORK_BASE,
  checkGithubInput,
  githubRequest,
  expectOk,
  expectShape,
} from '../../src/tools/github_api.js';

const TOKEN = 'ghp_secret_token_value';

function reply(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function recorder(responder) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, rawBody: init.body });
    return responder(String(url), init);
  };
  return { fetch, calls };
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name);
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : undefined;
}

test('constants', () => {
  assert.equal(FORK_REPO, 'Jaisheesh-2006/dayjs-nightshift');
  assert.equal(FORK_BASE, 'dev');
});

test('checkGithubInput defaults the repo to the fork', () => {
  const fetch = async () => reply({});
  const out = checkGithubInput({ token: 't', fetch });
  assert.deepEqual(out, { repo: FORK_REPO, token: 't', fetch });
});

test('checkGithubInput keeps a valid forkRepo', () => {
  const fetch = async () => reply({});
  const out = checkGithubInput({ forkRepo: 'me/other', token: 't', fetch });
  assert.equal(out.repo, 'me/other');
});

test('checkGithubInput refuses upstream owner iamkun in any case', () => {
  const fetch = async () => reply({});
  for (const repo of ['iamkun/dayjs', 'IAMKUN/dayjs', 'IamKun/fork']) {
    assert.throws(() => checkGithubInput({ forkRepo: repo, token: 't', fetch }), { message: 'upstream_refused' });
  }
});

test('checkGithubInput throws TypeError on bad forkRepo', () => {
  const fetch = async () => reply({});
  for (const forkRepo of ['noslash', 'a/b/c', '', 5, '/x', 'x/']) {
    assert.throws(() => checkGithubInput({ forkRepo, token: 't', fetch }), TypeError);
  }
});

test('checkGithubInput throws TypeError on bad token', () => {
  const fetch = async () => reply({});
  for (const token of ['', undefined, 12, null]) {
    assert.throws(() => checkGithubInput({ token, fetch }), TypeError);
  }
});

test('checkGithubInput throws TypeError when fetch is not a function', () => {
  assert.throws(() => checkGithubInput({ token: 't', fetch: 'nope' }), TypeError);
  assert.throws(() => checkGithubInput({ token: 't' }), TypeError);
});

test('githubRequest GET returns ok, status and parsed body; token only in Authorization', async () => {
  const { fetch, calls } = recorder(() => reply({ hello: 'world' }));
  const api = checkGithubInput({ token: TOKEN, fetch });
  const out = await githubRequest(api, 'GET', '/pulls?state=all');
  assert.deepEqual(out, { ok: true, status: 200, body: { hello: 'world' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'GET');
  assert.match(calls[0].url, /\/repos\/Jaisheesh-2006\/dayjs-nightshift\/pulls\?state=all$/);
  const auth = headerValue(calls[0].headers, 'authorization');
  assert.ok(auth && auth.includes(TOKEN));
  assert.ok(!calls[0].url.includes(TOKEN));
  assert.ok(!String(calls[0].rawBody ?? '').includes(TOKEN));
});

test('githubRequest sends the body as JSON', async () => {
  const { fetch, calls } = recorder(() => reply({ id: 1 }, 201));
  const api = checkGithubInput({ token: TOKEN, fetch });
  const out = await githubRequest(api, 'POST', '/git/trees', { tree: [1, 2] });
  assert.equal(out.ok, true);
  assert.equal(out.status, 201);
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].rawBody), { tree: [1, 2] });
  assert.ok(!calls[0].rawBody.includes(TOKEN));
});

test('githubRequest uses the checked repo in the URL', async () => {
  const { fetch, calls } = recorder(() => reply({}));
  const api = checkGithubInput({ forkRepo: 'me/other', token: TOKEN, fetch });
  await githubRequest(api, 'PATCH', '/pulls/3', { title: 'x' });
  assert.match(calls[0].url, /\/repos\/me\/other\/pulls\/3$/);
  assert.equal(calls[0].method, 'PATCH');
});

test('githubRequest returns HTTP errors as values', async () => {
  const { fetch } = recorder(() => reply({ message: 'Not Found' }, 404));
  const api = checkGithubInput({ token: TOKEN, fetch });
  const out = await githubRequest(api, 'GET', '/git/ref/heads/x');
  assert.equal(out.ok, false);
  assert.equal(out.status, 404);
  assert.deepEqual(out.body, { message: 'Not Found' });
});

test('githubRequest gives body null when the response has none', async () => {
  const { fetch } = recorder(() => ({
    ok: true,
    status: 204,
    json: async () => {
      throw new SyntaxError('Unexpected end of JSON input');
    },
  }));
  const api = checkGithubInput({ token: TOKEN, fetch });
  const out = await githubRequest(api, 'PUT', '/x');
  assert.equal(out.ok, true);
  assert.equal(out.status, 204);
  assert.equal(out.body, null);
});

test('githubRequest throws github_unauthorized on 401 and 403', async () => {
  for (const status of [401, 403]) {
    const { fetch } = recorder(() => reply({ message: 'bad' }, status));
    const api = checkGithubInput({ token: TOKEN, fetch });
    await assert.rejects(githubRequest(api, 'GET', '/pulls'), { message: `github_unauthorized:${status}` });
  }
});

test('githubRequest throws github_network when fetch rejects', async () => {
  const fetch = async () => {
    throw new Error('socket hang up');
  };
  const api = checkGithubInput({ token: TOKEN, fetch });
  await assert.rejects(githubRequest(api, 'GET', '/pulls'), { message: 'github_network:socket hang up' });
});

test('expectOk returns undefined for any 2xx reply, whatever its body', () => {
  for (const status of [200, 201, 204]) assert.equal(expectOk({ ok: true, status, body: {} }, 'pull'), undefined);
  assert.equal(expectOk({ ok: true, status: 200, body: null }, 'pull'), undefined);
});

test('expectOk throws github_http:<status>:<what> for any other reply', () => {
  for (const status of [404, 405, 409, 422, 429, 500, 502, 503]) {
    assert.throws(() => expectOk({ ok: false, status, body: null }, 'pull'), { name: 'Error', message: `github_http:${status}:pull` });
  }
  assert.throws(() => expectOk({ ok: false, status: 502, body: { message: 'x' } }, 'check runs'), { message: 'github_http:502:check runs' });
});

test('expectShape passes silently when the check holds', () => {
  assert.doesNotThrow(() => expectShape(true, 'pull'));
});

test('expectShape throws github_malformed:<what> when the check fails', () => {
  assert.throws(() => expectShape(false, 'pull'), { message: 'github_malformed:pull' });
  assert.throws(() => expectShape(0, 'check runs'), { message: 'github_malformed:check runs' });
});
