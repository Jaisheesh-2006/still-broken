import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fetchIssue, fetchIssues, fetchLinks, fetchTimeline, mentionsIn } from '../../src/tools/fetch_issues.js';

const API = 'https://api.github.com/repos/iamkun/dayjs';
const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 19, 0, 0, 0);
const RESET_SECONDS = 1798200000;
const RESET_ISO = new Date(RESET_SECONDS * 1000).toISOString();

const iso = (ms) => new Date(ms).toISOString();
const clock = (ms) => () => ms;

async function fixture(name) {
  const url = new URL(`../fixtures/fetch_issues/${name}`, import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

// Each test gets a fresh cache folder (the temp path contains a space on purpose).
async function withCacheDir(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'still broken cache '));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function reply({ status = 200, body = null, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => structuredClone(body),
  };
}

function headerMap(headers) {
  const entries = headers instanceof Headers ? [...headers.entries()] : Object.entries(headers ?? {});
  const out = {};
  for (const [key, value] of entries) out[key.toLowerCase()] = String(value);
  return out;
}

// A fake fetch that records every call. The responder may return a reply or throw.
function fakeFetch(responder) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url: String(url), options, headers: headerMap(options.headers) });
    return responder(String(url), calls.length);
  };
  fn.calls = calls;
  return fn;
}

const always = (response) => fakeFetch(() => response);
const failing = () =>
  fakeFetch(() => {
    throw new Error('network down');
  });

function rawIssue(number, overrides = {}) {
  return {
    number,
    title: `Issue ${number}`,
    body: `Body ${number}`,
    created_at: '2020-06-11T00:00:00Z',
    labels: [{ id: 1, name: 'bug' }],
    state: 'open',
    html_url: `https://github.com/iamkun/dayjs/issues/${number}`,
    ...overrides,
  };
}

function expectedIssue(number, overrides = {}) {
  return {
    number,
    title: `Issue ${number}`,
    body: `Body ${number}`,
    createdAt: '2020-06-11T00:00:00Z',
    labels: ['bug'],
    state: 'open',
    url: `https://github.com/iamkun/dayjs/issues/${number}`,
    ...overrides,
  };
}

function prEvent({ number, state = 'open', mergedAt = null, title = 'Unrelated change', body = null } = {}) {
  return {
    event: 'cross-referenced',
    source: {
      type: 'issue',
      issue: {
        number,
        state,
        title,
        body,
        html_url: `https://github.com/iamkun/dayjs/pull/${number}`,
        pull_request: { url: `${API}/pulls/${number}`, merged_at: mergedAt },
      },
    },
  };
}

function expectedPr(number, overrides = {}) {
  return {
    number,
    state: 'open',
    merged: false,
    url: `https://github.com/iamkun/dayjs/pull/${number}`,
    closesIssue: false,
    ...overrides,
  };
}

const comment = (body) => ({ event: 'commented', body });

/** A cross-reference from an issue (not a pull request) of the repository `repo`. */
function issueEvent(number, repo = 'iamkun/dayjs') {
  return {
    event: 'cross-referenced',
    source: { type: 'issue', issue: { number, state: 'open', title: 't', body: null, html_url: `https://github.com/${repo}/issues/${number}` } },
  };
}

// The four functions share the same cache, rate-limit and error rules, so those tests run for each.
const subjects = [
  {
    name: 'fetchIssues',
    call: (input) => fetchIssues(input),
    url: `${API}/issues?state=open&per_page=100&page=1`,
    key: 'issues',
    empty: [],
    body: [rawIssue(1), rawIssue(2)],
    data: [expectedIssue(1), expectedIssue(2)],
    otherBody: [rawIssue(3)],
    otherData: [expectedIssue(3)],
    malformedBody: { not: 'an array' },
  },
  {
    name: 'fetchIssue',
    call: (input) => fetchIssue({ number: 929, ...input }),
    url: `${API}/issues/929`,
    key: 'issue',
    empty: null,
    body: rawIssue(929),
    data: expectedIssue(929),
    otherBody: rawIssue(929, { title: 'Changed title' }),
    otherData: expectedIssue(929, { title: 'Changed title' }),
    malformedBody: 'oops',
  },
  {
    name: 'fetchTimeline',
    call: (input) => fetchTimeline({ number: 929, ...input }),
    url: `${API}/issues/929/timeline?per_page=100`,
    key: 'linkedPrs',
    empty: [],
    body: [prEvent({ number: 930 })],
    data: [expectedPr(930)],
    otherBody: [prEvent({ number: 931 })],
    otherData: [expectedPr(931)],
    malformedBody: { not: 'an array' },
  },
  {
    name: 'fetchLinks',
    call: (input) => fetchLinks({ number: 929, ...input }),
    url: `${API}/issues/929/timeline?per_page=100`,
    key: 'links',
    empty: [],
    body: [comment('Same as issue #1237')],
    data: [1237],
    otherBody: [comment('Same as issue #596')],
    otherData: [596],
    malformedBody: { not: 'an array' },
  },
];

const rateLimitReplies = [
  ['429 without headers', { status: 429 }, null],
  ['429 with a reset header', { status: 429, headers: { 'x-ratelimit-reset': String(RESET_SECONDS) } }, RESET_ISO],
  [
    '403 with remaining 0 and a reset header',
    { status: 403, headers: { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(RESET_SECONDS) } },
    RESET_ISO,
  ],
  ['403 with remaining 0 and no reset header', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }, null],
];

const failureReplies = [
  ['status 500', () => always(reply({ status: 500 }))],
  ['status 403 without the rate-limit header', () => always(reply({ status: 403 }))],
  [
    'status 403 with requests remaining',
    () => always(reply({ status: 403, headers: { 'x-ratelimit-remaining': '12' } })),
  ],
  ['fetch rejecting', () => failing()],
];

for (const s of subjects) {
  test(`${s.name}: sends the documented request and headers with a token`, async () => {
    await withCacheDir(async (cacheDir) => {
      const fetch = always(reply({ body: s.body }));
      await s.call({ token: 'test-token', fetch, cacheDir, now: clock(T0) });
      assert.equal(fetch.calls.length, 1);
      assert.equal(fetch.calls[0].url, s.url);
      assert.deepEqual(fetch.calls[0].headers, {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'still-broken',
        authorization: 'Bearer test-token',
      });
    });
  });

  for (const [label, token] of [
    ['no token', undefined],
    ['an empty token', ''],
  ]) {
    test(`${s.name}: sends no authorization header with ${label}`, async () => {
      await withCacheDir(async (cacheDir) => {
        const fetch = always(reply({ body: s.body }));
        await s.call({ token, fetch, cacheDir, now: clock(T0) });
        assert.deepEqual(fetch.calls[0].headers, {
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'still-broken',
        });
      });
    });
  }

  test(`${s.name}: a successful fetch returns the network outcome and writes the cache under github/`, async () => {
    await withCacheDir(async (cacheDir) => {
      const fetch = always(reply({ body: s.body }));
      const result = await s.call({ fetch, cacheDir, now: clock(T0) });
      assert.deepEqual(result, {
        outcome: 'network',
        fetchedAt: iso(T0),
        resetAt: null,
        [s.key]: s.data,
      });
      assert.deepEqual(await readdir(cacheDir), ['github']);
      const files = await readdir(path.join(cacheDir, 'github'), { recursive: true });
      assert.ok(files.length > 0, 'expected at least one cache file under github/');
    });
  });

  test(`${s.name}: uses Date.now when now is not injected`, async () => {
    await withCacheDir(async (cacheDir) => {
      const fetch = always(reply({ body: s.body }));
      const before = Date.now();
      const result = await s.call({ fetch, cacheDir });
      const after = Date.now();
      assert.equal(result.outcome, 'network');
      const fetchedMs = Date.parse(result.fetchedAt);
      assert.ok(fetchedMs >= before && fetchedMs <= after);
    });
  });

  test(`${s.name}: a cache younger than 24 hours is returned without calling fetch`, async () => {
    await withCacheDir(async (cacheDir) => {
      await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0) });
      const fetch = always(reply({ body: s.otherBody }));
      const result = await s.call({ fetch, cacheDir, now: clock(T0 + 23 * HOUR) });
      assert.equal(fetch.calls.length, 0);
      assert.deepEqual(result, {
        outcome: 'cache',
        fetchedAt: iso(T0),
        resetAt: null,
        [s.key]: s.data,
      });
    });
  });

  test(`${s.name}: a cache older than 24 hours is fetched again and replaced`, async () => {
    await withCacheDir(async (cacheDir) => {
      await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0) });
      const fetch = always(reply({ body: s.otherBody }));
      const later = T0 + 25 * HOUR;
      const result = await s.call({ fetch, cacheDir, now: clock(later) });
      assert.equal(fetch.calls.length, 1);
      assert.deepEqual(result, {
        outcome: 'network',
        fetchedAt: iso(later),
        resetAt: null,
        [s.key]: s.otherData,
      });
      const again = await s.call({ fetch: failing(), cacheDir, now: clock(later + HOUR) });
      assert.equal(again.outcome, 'cache');
      assert.deepEqual(again[s.key], s.otherData);
      assert.equal(again.fetchedAt, iso(later));
    });
  });

  test(`${s.name}: maxAgeMs overrides the 24 hour default`, async () => {
    await withCacheDir(async (cacheDir) => {
      const maxAgeMs = 10 * 60 * 1000;
      await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0), maxAgeMs });
      const young = always(reply({ body: s.otherBody }));
      const cached = await s.call({ fetch: young, cacheDir, now: clock(T0 + 9 * 60 * 1000), maxAgeMs });
      assert.equal(cached.outcome, 'cache');
      assert.equal(young.calls.length, 0);
      const old = always(reply({ body: s.otherBody }));
      const refreshed = await s.call({ fetch: old, cacheDir, now: clock(T0 + 11 * 60 * 1000), maxAgeMs });
      assert.equal(refreshed.outcome, 'network');
      assert.equal(old.calls.length, 1);
      assert.deepEqual(refreshed[s.key], s.otherData);
    });
  });

  test(`${s.name}: a longer maxAgeMs keeps an old cache fresh`, async () => {
    await withCacheDir(async (cacheDir) => {
      const maxAgeMs = 72 * HOUR;
      await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0), maxAgeMs });
      const fetch = always(reply({ body: s.otherBody }));
      const result = await s.call({ fetch, cacheDir, now: clock(T0 + 48 * HOUR), maxAgeMs });
      assert.equal(result.outcome, 'cache');
      assert.equal(fetch.calls.length, 0);
    });
  });

  for (const [label, response, resetAt] of rateLimitReplies) {
    test(`${s.name}: rate limit (${label}) with no cache returns empty data`, async () => {
      await withCacheDir(async (cacheDir) => {
        const fetch = always(reply(response));
        const result = await s.call({ fetch, cacheDir, now: clock(T0) });
        assert.deepEqual(result, {
          outcome: 'rate_limited',
          fetchedAt: null,
          resetAt,
          [s.key]: s.empty,
        });
      });
    });

    test(`${s.name}: rate limit (${label}) returns the cache of any age`, async () => {
      await withCacheDir(async (cacheDir) => {
        await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0) });
        const result = await s.call({
          fetch: always(reply(response)),
          cacheDir,
          now: clock(T0 + 100 * 24 * HOUR),
        });
        assert.deepEqual(result, {
          outcome: 'rate_limited',
          fetchedAt: iso(T0),
          resetAt,
          [s.key]: s.data,
        });
      });
    });
  }

  for (const [label, makeFetch] of failureReplies) {
    test(`${s.name}: ${label} with no cache rejects with an Error`, async () => {
      await withCacheDir(async (cacheDir) => {
        await assert.rejects(s.call({ fetch: makeFetch(), cacheDir, now: clock(T0) }), Error);
      });
    });

    test(`${s.name}: ${label} falls back to the cache of any age as stale_cache`, async () => {
      await withCacheDir(async (cacheDir) => {
        await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0) });
        const result = await s.call({ fetch: makeFetch(), cacheDir, now: clock(T0 + 30 * 24 * HOUR) });
        assert.deepEqual(result, {
          outcome: 'stale_cache',
          fetchedAt: iso(T0),
          resetAt: null,
          [s.key]: s.data,
        });
      });
    });
  }

  test(`${s.name}: a malformed body rejects and leaves the existing cache unchanged`, async () => {
    await withCacheDir(async (cacheDir) => {
      await s.call({ fetch: always(reply({ body: s.body })), cacheDir, now: clock(T0) });
      await assert.rejects(
        s.call({ fetch: always(reply({ body: s.malformedBody })), cacheDir, now: clock(T0 + 25 * HOUR) }),
        Error,
      );
      const result = await s.call({ fetch: failing(), cacheDir, now: clock(T0 + 26 * HOUR) });
      assert.deepEqual(result, {
        outcome: 'stale_cache',
        fetchedAt: iso(T0),
        resetAt: null,
        [s.key]: s.data,
      });
    });
  });

  test(`${s.name}: a malformed body with no cache rejects and writes nothing to the cache`, async () => {
    await withCacheDir(async (cacheDir) => {
      await assert.rejects(
        s.call({ fetch: always(reply({ body: s.malformedBody })), cacheDir, now: clock(T0) }),
        Error,
      );
      await assert.rejects(s.call({ fetch: failing(), cacheDir, now: clock(T0 + HOUR) }), Error);
    });
  });
}

// ---------- fetchIssues ----------

function pageOf(page, count = 100, { prEvery = 0 } = {}) {
  const items = [];
  for (let i = 1; i <= count; i += 1) {
    const number = (page - 1) * 100 + i;
    const item = rawIssue(number);
    if (prEvery > 0 && i % prEvery === 0) item.pull_request = { url: `${API}/pulls/${number}` };
    items.push(item);
  }
  return items;
}

function pagedFetch(pages) {
  return fakeFetch((url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return reply({ body: pages[page - 1] ?? [] });
  });
}

test('fetchIssues: maps the recorded GitHub page to Issue objects and drops pull requests', async () => {
  const page = await fixture('issues-page.json');
  await withCacheDir(async (cacheDir) => {
    const result = await fetchIssues({ fetch: always(reply({ body: page })), cacheDir, now: clock(T0) });
    assert.equal(result.outcome, 'network');
    assert.deepEqual(result.issues, [
      {
        number: 929,
        title: 'customParseFormat strict mode bug',
        body: "dayjs 1.8.28\n```js\ndayjs('2018-04-01 00:01:00 +0000', 'YYYY-MM-DD HH:mm:ss ZZ', true)\n```\nexpected a valid date",
        createdAt: '2020-06-11T08:30:00Z',
        labels: ['bug', 'plugin'],
        state: 'open',
        url: 'https://github.com/iamkun/dayjs/issues/929',
      },
      {
        number: 1010,
        title: 'Quarter format odd',
        body: '',
        createdAt: '2021-01-05T12:00:00Z',
        labels: [],
        state: 'open',
        url: 'https://github.com/iamkun/dayjs/issues/1010',
      },
    ]);
  });
});

test('fetchIssues: labels may be strings or objects with a name, and extra fields are ignored', async () => {
  await withCacheDir(async (cacheDir) => {
    const body = [
      rawIssue(1, { labels: ['bug', { name: 'plugin', color: 'fff' }, { id: 5, name: 'help wanted' }] }),
    ];
    const result = await fetchIssues({ fetch: always(reply({ body })), cacheDir, now: clock(T0) });
    assert.deepEqual(result.issues, [expectedIssue(1, { labels: ['bug', 'plugin', 'help wanted'] })]);
  });
});

test('fetchIssues: a null body becomes an empty string', async () => {
  await withCacheDir(async (cacheDir) => {
    const body = [rawIssue(1, { body: null })];
    const result = await fetchIssues({ fetch: always(reply({ body })), cacheDir, now: clock(T0) });
    assert.equal(result.issues[0].body, '');
  });
});

test('fetchIssues: an empty first page gives an empty issue list from the network', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = always(reply({ body: [] }));
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0) });
    assert.deepEqual(result, { outcome: 'network', fetchedAt: iso(T0), resetAt: null, issues: [] });
    assert.equal(fetch.calls.length, 1);
  });
});

test('fetchIssues: keeps reading pages until one has fewer than 100 items and keeps order', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = pagedFetch([pageOf(1), pageOf(2), pageOf(3, 7)]);
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0) });
    assert.deepEqual(
      fetch.calls.map((call) => call.url),
      [1, 2, 3].map((n) => `${API}/issues?state=open&per_page=100&page=${n}`),
    );
    assert.equal(result.issues.length, 207);
    assert.deepEqual(
      result.issues.map((issue) => issue.number),
      Array.from({ length: 207 }, (_, i) => i + 1),
    );
  });
});

test('fetchIssues: a full page followed by an empty page stops after the empty page', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = pagedFetch([pageOf(1), []]);
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0) });
    assert.equal(fetch.calls.length, 2);
    assert.equal(result.issues.length, 100);
  });
});

test('fetchIssues: pull requests count toward the page size of 100', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = pagedFetch([pageOf(1, 100, { prEvery: 10 }), pageOf(2, 5)]);
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0) });
    assert.equal(fetch.calls.length, 2);
    assert.equal(result.issues.length, 90 + 5);
    assert.ok(result.issues.every((issue) => issue.number % 10 !== 0 || issue.number > 100));
  });
});

test('fetchIssues: maxPages stops reading early', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = pagedFetch([pageOf(1), pageOf(2), pageOf(3)]);
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0), maxPages: 2 });
    assert.equal(fetch.calls.length, 2);
    assert.equal(result.issues.length, 200);
    assert.equal(result.outcome, 'network');
  });
});

test('fetchIssues: maxPages of 1 reads a single page', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = pagedFetch([pageOf(1), pageOf(2)]);
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0), maxPages: 1 });
    assert.equal(fetch.calls.length, 1);
    assert.equal(result.issues.length, 100);
  });
});

test('fetchIssues: maxPages defaults to 20', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = fakeFetch((url) => {
      const page = Number(new URL(url).searchParams.get('page'));
      return reply({ body: pageOf(page) });
    });
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0) });
    assert.equal(fetch.calls.length, 20);
    assert.equal(new URL(fetch.calls[19].url).searchParams.get('page'), '20');
    assert.equal(result.issues.length, 2000);
  });
});

test('fetchIssues: the cache holds the concatenation of all pages', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssues({ fetch: pagedFetch([pageOf(1), pageOf(2, 50)]), cacheDir, now: clock(T0) });
    const fetch = always(reply({ body: [] }));
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 0);
    assert.equal(result.outcome, 'cache');
    assert.equal(result.issues.length, 150);
    assert.equal(result.issues[149].number, 150);
  });
});

test('fetchIssues: a pull request item is dropped even when it lacks the issue fields', async () => {
  await withCacheDir(async (cacheDir) => {
    const body = [{ pull_request: {}, number: 'bad', title: 5 }, rawIssue(7)];
    const result = await fetchIssues({ fetch: always(reply({ body })), cacheDir, now: clock(T0) });
    assert.deepEqual(result.issues, [expectedIssue(7)]);
  });
});

test('fetchIssues: a rate-limited later page discards the pages already read (no cache)', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = fakeFetch((url) =>
      url.endsWith('page=1')
        ? reply({ body: pageOf(1) })
        : reply({ status: 429, headers: { 'x-ratelimit-reset': String(RESET_SECONDS) } }),
    );
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0) });
    assert.deepEqual(result, { outcome: 'rate_limited', fetchedAt: null, resetAt: RESET_ISO, issues: [] });
    assert.equal(fetch.calls.length, 2);
  });
});

test('fetchIssues: a rate-limited later page returns the cache instead of the partial pages', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssues({ fetch: always(reply({ body: [rawIssue(500)] })), cacheDir, now: clock(T0) });
    const fetch = fakeFetch((url) =>
      url.endsWith('page=1') ? reply({ body: pageOf(1) }) : reply({ status: 429 }),
    );
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0 + 48 * HOUR) });
    assert.deepEqual(result, {
      outcome: 'rate_limited',
      fetchedAt: iso(T0),
      resetAt: null,
      issues: [expectedIssue(500)],
    });
  });
});

test('fetchIssues: a failing later page rejects when there is no cache', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = fakeFetch((url) =>
      url.endsWith('page=1') ? reply({ body: pageOf(1) }) : reply({ status: 500 }),
    );
    await assert.rejects(fetchIssues({ fetch, cacheDir, now: clock(T0) }), Error);
  });
});

test('fetchIssues: a failing later page returns the cache as stale_cache', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssues({ fetch: always(reply({ body: [rawIssue(500)] })), cacheDir, now: clock(T0) });
    const fetch = fakeFetch((url) =>
      url.endsWith('page=1') ? reply({ body: pageOf(1) }) : reply({ status: 502 }),
    );
    const result = await fetchIssues({ fetch, cacheDir, now: clock(T0 + 48 * HOUR) });
    assert.equal(result.outcome, 'stale_cache');
    assert.deepEqual(result.issues, [expectedIssue(500)]);
    assert.equal(result.fetchedAt, iso(T0));
  });
});

test('fetchIssues: a later page that is not an array rejects', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = fakeFetch((url) =>
      url.endsWith('page=1') ? reply({ body: pageOf(1) }) : reply({ body: { message: 'oops' } }),
    );
    await assert.rejects(fetchIssues({ fetch, cacheDir, now: clock(T0) }), Error);
  });
});

// Each case breaks one field of an otherwise valid issue.
const malformedIssueCases = [
  ['number is missing', (item) => delete item.number],
  ['number is 0', (item) => Object.assign(item, { number: 0 })],
  ['number is negative', (item) => Object.assign(item, { number: -3 })],
  ['number is not an integer', (item) => Object.assign(item, { number: 1.5 })],
  ['number is a string', (item) => Object.assign(item, { number: '7' })],
  ['title is missing', (item) => delete item.title],
  ['title is a number', (item) => Object.assign(item, { title: 5 })],
  ['body is missing', (item) => delete item.body],
  ['body is a number', (item) => Object.assign(item, { body: 5 })],
  ['created_at is missing', (item) => delete item.created_at],
  ['created_at is a number', (item) => Object.assign(item, { created_at: 123 })],
  ['labels is missing', (item) => delete item.labels],
  ['labels is a string', (item) => Object.assign(item, { labels: 'bug' })],
  ['a label is a number', (item) => Object.assign(item, { labels: [5] })],
  ['a label is null', (item) => Object.assign(item, { labels: [null] })],
  ['a label object has no name', (item) => Object.assign(item, { labels: [{ id: 1 }] })],
  ['a label name is not a string', (item) => Object.assign(item, { labels: [{ name: 5 }] })],
  ['state is missing', (item) => delete item.state],
  ['state is a number', (item) => Object.assign(item, { state: 1 })],
  ['html_url is missing', (item) => delete item.html_url],
  ['html_url is a number', (item) => Object.assign(item, { html_url: 5 })],
];

for (const [label, damage] of malformedIssueCases) {
  test(`fetchIssues: rejects when ${label}`, async () => {
    await withCacheDir(async (cacheDir) => {
      const item = rawIssue(7);
      damage(item);
      const body = [rawIssue(6), item];
      await assert.rejects(fetchIssues({ fetch: always(reply({ body })), cacheDir, now: clock(T0) }), Error);
    });
  });

  test(`fetchIssue: rejects when ${label}`, async () => {
    await withCacheDir(async (cacheDir) => {
      const item = rawIssue(7);
      damage(item);
      await assert.rejects(
        fetchIssue({ number: 7, fetch: always(reply({ body: item })), cacheDir, now: clock(T0) }),
        Error,
      );
    });
  });
}

// ---------- fetchIssue ----------

test('fetchIssue: maps the recorded issue and requests the issue URL', async () => {
  const body = await fixture('issue-929.json');
  await withCacheDir(async (cacheDir) => {
    const fetch = always(reply({ body }));
    const result = await fetchIssue({ number: 929, fetch, cacheDir, now: clock(T0) });
    assert.equal(fetch.calls[0].url, `${API}/issues/929`);
    assert.deepEqual(result, {
      outcome: 'network',
      fetchedAt: iso(T0),
      resetAt: null,
      issue: {
        number: 929,
        title: 'customParseFormat strict mode bug',
        body: "dayjs 1.8.28\n```js\ndayjs('2018-04-01 00:01:00 +0000', 'YYYY-MM-DD HH:mm:ss ZZ', true)\n```\nexpected a valid date",
        createdAt: '2020-06-11T08:30:00Z',
        labels: ['bug', 'plugin'],
        state: 'open',
        url: 'https://github.com/iamkun/dayjs/issues/929',
      },
    });
  });
});

test('fetchIssue: a null body becomes an empty string', async () => {
  await withCacheDir(async (cacheDir) => {
    const body = rawIssue(5, { body: null });
    const result = await fetchIssue({ number: 5, fetch: always(reply({ body })), cacheDir, now: clock(T0) });
    assert.equal(result.issue.body, '');
  });
});

test('fetchIssue: status 404 is not_found, with no data and nothing cached', async () => {
  await withCacheDir(async (cacheDir) => {
    const result = await fetchIssue({
      number: 404,
      fetch: always(reply({ status: 404, body: { message: 'Not Found' } })),
      cacheDir,
      now: clock(T0),
    });
    assert.deepEqual(result, { outcome: 'not_found', fetchedAt: null, resetAt: null, issue: null });
    const fetch = always(reply({ body: rawIssue(404) }));
    const again = await fetchIssue({ number: 404, fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 1);
    assert.equal(again.outcome, 'network');
  });
});

test('fetchIssue: a not_found result is not used as a stale cache', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssue({ number: 404, fetch: always(reply({ status: 404 })), cacheDir, now: clock(T0) });
    await assert.rejects(
      fetchIssue({ number: 404, fetch: always(reply({ status: 500 })), cacheDir, now: clock(T0 + HOUR) }),
      Error,
    );
  });
});

test('fetchIssue: an item with a pull_request key is not_found and not cached', async () => {
  const body = await fixture('issue-pr-930.json');
  await withCacheDir(async (cacheDir) => {
    const result = await fetchIssue({ number: 930, fetch: always(reply({ body })), cacheDir, now: clock(T0) });
    assert.deepEqual(result, { outcome: 'not_found', fetchedAt: null, resetAt: null, issue: null });
    await assert.rejects(
      fetchIssue({ number: 930, fetch: failing(), cacheDir, now: clock(T0 + HOUR) }),
      Error,
    );
  });
});

test('fetchIssue: caches each issue number separately', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssue({ number: 1, fetch: always(reply({ body: rawIssue(1) })), cacheDir, now: clock(T0) });
    const fetch = always(reply({ body: rawIssue(2) }));
    const second = await fetchIssue({ number: 2, fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].url, `${API}/issues/2`);
    assert.equal(second.outcome, 'network');
    assert.equal(second.issue.number, 2);
    const first = await fetchIssue({ number: 1, fetch: failing(), cacheDir, now: clock(T0 + 2 * HOUR) });
    assert.equal(first.outcome, 'cache');
    assert.equal(first.issue.number, 1);
  });
});

test('fetchIssue: the cache is separate from the fetchIssues list cache', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssues({ fetch: always(reply({ body: [rawIssue(929)] })), cacheDir, now: clock(T0) });
    const fetch = always(reply({ body: rawIssue(929) }));
    const result = await fetchIssue({ number: 929, fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 1);
    assert.equal(result.outcome, 'network');
  });
});

for (const [label, body] of [
  ['an array', [rawIssue(5)]],
  ['null', null],
  ['a string', 'oops'],
]) {
  test(`fetchIssue: rejects when the body is ${label}`, async () => {
    await withCacheDir(async (cacheDir) => {
      await assert.rejects(
        fetchIssue({ number: 5, fetch: always(reply({ body })), cacheDir, now: clock(T0) }),
        Error,
      );
    });
  });
}

for (const [label, number] of [
  ['zero', 0],
  ['negative', -1],
  ['fractional', 1.5],
  ['a numeric string', '12'],
  ['NaN', Number.NaN],
  ['undefined', undefined],
]) {
  test(`fetchIssue: rejects with a TypeError and does not fetch when number is ${label}`, async () => {
    await withCacheDir(async (cacheDir) => {
      const fetch = always(reply({ body: rawIssue(1) }));
      await assert.rejects(fetchIssue({ number, fetch, cacheDir, now: clock(T0) }), TypeError);
      assert.equal(fetch.calls.length, 0);
    });
  });

  test(`fetchTimeline: rejects with a TypeError and does not fetch when number is ${label}`, async () => {
    await withCacheDir(async (cacheDir) => {
      const fetch = always(reply({ body: [] }));
      await assert.rejects(fetchTimeline({ number, fetch, cacheDir, now: clock(T0) }), TypeError);
      assert.equal(fetch.calls.length, 0);
    });
  });
}

// ---------- mentionsIn ----------

for (const [text, expected] of [
  ['Same as issue #1237; see other/repo#5', [1237]],
  ['iamkun/dayjs#596', [596]],
  ['see https://github.com/iamkun/dayjs/issues/596.', [596]],
  ['https://github.com/other/repo/issues/596', []],
  ['#9, #100, #9 and iamkun/dayjs#20', [9, 20, 100]],
  ['(#7) #8.', [7, 8]],
  ['no number, 596 alone, # 5', []],
  ['', []],
]) {
  test(`mentionsIn: ${JSON.stringify(text)} → ${JSON.stringify(expected)}`, () => {
    assert.deepEqual(mentionsIn(text), expected);
  });
}

test('mentionsIn: throws TypeError when text is not a string', () => {
  for (const text of [undefined, null, 5, {}, ['#5']]) assert.throws(() => mentionsIn(text), TypeError, String(text));
});

// ---------- fetchLinks ----------

async function linksOf(events, number = 596) {
  let result;
  await withCacheDir(async (cacheDir) => {
    result = await fetchLinks({ number, fetch: always(reply({ body: events })), cacheDir, now: clock(T0) });
  });
  return result;
}

test('fetchLinks: the issues comments mention and the issues that mention it, distinct and ascending', async () => {
  const result = await linksOf([issueEvent(1300), comment('Same as issue #1237'), comment('#20 and #1237'), issueEvent(1237)]);
  assert.equal(result.outcome, 'network');
  assert.deepEqual(result.links, [20, 1237, 1300]);
});

test('fetchLinks: never the issue itself', async () => {
  assert.deepEqual((await linksOf([comment('#596 is still open, like #1237'), issueEvent(596)])).links, [1237]);
});

test('fetchLinks: a cross-reference from a pull request or another repository is not a link', async () => {
  assert.deepEqual((await linksOf([prEvent({ number: 930 }), issueEvent(7, 'other/repo'), issueEvent(8, 'iamkun/dayjs-extra')])).links, []);
});

test('fetchLinks: other events, and a comment without a text, give no link', async () => {
  assert.deepEqual((await linksOf([{ event: 'labeled', body: '#5' }, { event: 'closed' }, comment(null), comment('no number')])).links, []);
  assert.deepEqual((await linksOf([])).links, []);
});

test('fetchLinks: status 404 is not_found without links', async () => {
  await withCacheDir(async (cacheDir) => {
    const result = await fetchLinks({ number: 404, fetch: always(reply({ status: 404 })), cacheDir, now: clock(T0) });
    assert.equal(result.outcome, 'not_found');
    assert.deepEqual(result.links, []);
  });
});

test('fetchLinks: its cache is per issue and apart from the fetchTimeline cache', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchTimeline({ number: 1, fetch: always(reply({ body: [prEvent({ number: 10 })] })), cacheDir, now: clock(T0) });
    const first = await fetchLinks({ number: 1, fetch: always(reply({ body: [comment('#11')] })), cacheDir, now: clock(T0) });
    assert.equal(first.outcome, 'network');
    const second = await fetchLinks({ number: 2, fetch: always(reply({ body: [comment('#12')] })), cacheDir, now: clock(T0) });
    assert.deepEqual([second.outcome, second.links], ['network', [12]]);
    const again = await fetchLinks({ number: 1, fetch: failing(), cacheDir, now: clock(T0 + HOUR) });
    assert.deepEqual([again.outcome, again.links], ['cache', [11]]);
    const timeline = await fetchTimeline({ number: 1, fetch: failing(), cacheDir, now: clock(T0 + HOUR) });
    assert.deepEqual(timeline.linkedPrs, [expectedPr(10)]);
  });
});

test('fetchLinks: rejects with a TypeError and does not fetch when number is not a positive integer', async () => {
  await withCacheDir(async (cacheDir) => {
    for (const number of [0, -1, 1.5, '596', null, undefined, Number.NaN]) {
      const fetch = always(reply({ body: [] }));
      await assert.rejects(fetchLinks({ number, fetch, cacheDir, now: clock(T0) }), TypeError, String(number));
      assert.equal(fetch.calls.length, 0);
    }
  });
});

// ---------- fetchTimeline ----------

async function timelineFor(events, number = 929) {
  let result;
  await withCacheDir(async (cacheDir) => {
    result = await fetchTimeline({ number, fetch: always(reply({ body: events })), cacheDir, now: clock(T0) });
  });
  return result;
}

test('fetchTimeline: finds the pull requests in the recorded timeline and ignores every other event', async () => {
  const events = await fixture('timeline-929.json');
  const result = await timelineFor(events);
  assert.equal(result.outcome, 'network');
  assert.equal(result.fetchedAt, iso(T0));
  assert.equal(result.resetAt, null);
  assert.deepEqual(result.linkedPrs, [
    expectedPr(930, { closesIssue: true }),
    expectedPr(932, { state: 'closed', merged: true, closesIssue: false }),
    expectedPr(933, { state: 'closed', merged: true, closesIssue: true }),
  ]);
});

test('fetchTimeline: an empty timeline gives no linked pull requests', async () => {
  const result = await timelineFor([]);
  assert.deepEqual(result, { outcome: 'network', fetchedAt: iso(T0), resetAt: null, linkedPrs: [] });
});

test('fetchTimeline: requests one page of the timeline', async () => {
  await withCacheDir(async (cacheDir) => {
    const fetch = always(reply({ body: [] }));
    await fetchTimeline({ number: 12, fetch, cacheDir, now: clock(T0) });
    assert.equal(fetch.calls.length, 1);
    assert.equal(fetch.calls[0].url, `${API}/issues/12/timeline?per_page=100`);
  });
});

test('fetchTimeline: status 404 is not_found and is not cached', async () => {
  await withCacheDir(async (cacheDir) => {
    const result = await fetchTimeline({
      number: 404,
      fetch: always(reply({ status: 404 })),
      cacheDir,
      now: clock(T0),
    });
    assert.deepEqual(result, { outcome: 'not_found', fetchedAt: null, resetAt: null, linkedPrs: [] });
    await assert.rejects(
      fetchTimeline({ number: 404, fetch: failing(), cacheDir, now: clock(T0 + HOUR) }),
      Error,
    );
  });
});

test('fetchTimeline: caches each issue number separately', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchTimeline({ number: 1, fetch: always(reply({ body: [prEvent({ number: 10 })] })), cacheDir, now: clock(T0) });
    const fetch = always(reply({ body: [prEvent({ number: 20 })] }));
    const second = await fetchTimeline({ number: 2, fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 1);
    assert.equal(second.outcome, 'network');
    assert.equal(second.linkedPrs[0].number, 20);
    const first = await fetchTimeline({ number: 1, fetch: failing(), cacheDir, now: clock(T0 + 2 * HOUR) });
    assert.equal(first.outcome, 'cache');
    assert.equal(first.linkedPrs[0].number, 10);
  });
});

test('fetchTimeline: the cache is separate from the fetchIssue cache', async () => {
  await withCacheDir(async (cacheDir) => {
    await fetchIssue({ number: 929, fetch: always(reply({ body: rawIssue(929) })), cacheDir, now: clock(T0) });
    const fetch = always(reply({ body: [] }));
    const result = await fetchTimeline({ number: 929, fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 1);
    assert.equal(result.outcome, 'network');
  });
});

for (const [label, body] of [
  ['an object', { events: [] }],
  ['null', null],
  ['a string', 'oops'],
]) {
  test(`fetchTimeline: rejects when the body is ${label}`, async () => {
    await withCacheDir(async (cacheDir) => {
      await assert.rejects(
        fetchTimeline({ number: 5, fetch: always(reply({ body })), cacheDir, now: clock(T0) }),
        Error,
      );
    });
  });
}

for (const [label, number] of [
  ['missing', undefined],
  ['0', 0],
  ['a string', '930'],
  ['fractional', 1.5],
  ['negative', -4],
]) {
  test(`fetchTimeline: rejects when a pull request event has a number that is ${label}`, async () => {
    const event = prEvent({ number: 930 });
    if (number === undefined) delete event.source.issue.number;
    else event.source.issue.number = number;
    await withCacheDir(async (cacheDir) => {
      await assert.rejects(
        fetchTimeline({ number: 929, fetch: always(reply({ body: [event] })), cacheDir, now: clock(T0) }),
        Error,
      );
    });
  });
}

test('fetchTimeline: a cross-reference from a plain issue is ignored even with a bad number', async () => {
  const event = prEvent({ number: 930 });
  delete event.source.issue.pull_request;
  event.source.issue.number = 'bad';
  const result = await timelineFor([event, prEvent({ number: 931 })]);
  assert.deepEqual(result.linkedPrs, [expectedPr(931)]);
});

test('fetchTimeline: other events are ignored even when they look like pull request references', async () => {
  const lookalike = { ...prEvent({ number: 930, body: 'Fixes #929' }), event: 'referenced' };
  const result = await timelineFor([lookalike, { event: 'commented', body: 'Fixes #929' }, prEvent({ number: 931 })]);
  assert.deepEqual(result.linkedPrs, [expectedPr(931)]);
});

test('fetchTimeline: merged is true only when merged_at is a non-empty string', async () => {
  const unmerged = prEvent({ number: 1, state: 'closed', mergedAt: null });
  const empty = prEvent({ number: 2, state: 'closed', mergedAt: '' });
  const absent = prEvent({ number: 3, state: 'closed' });
  delete absent.source.issue.pull_request.merged_at;
  const merged = prEvent({ number: 4, state: 'closed', mergedAt: '2020-07-01T10:00:00Z' });
  const result = await timelineFor([unmerged, empty, absent, merged]);
  assert.deepEqual(
    result.linkedPrs.map((pr) => [pr.number, pr.merged, pr.state]),
    [
      [1, false, 'closed'],
      [2, false, 'closed'],
      [3, false, 'closed'],
      [4, true, 'closed'],
    ],
  );
});

const closingTexts = [
  'Fixes #929',
  'fixes #929',
  'FIXES #929',
  'Close #929',
  'closes #929',
  'Closed #929',
  'fix #929',
  'Fixed #929',
  'resolve #929',
  'Resolves #929',
  'RESOLVED #929',
  'Fixes: #929',
  'Fixes:   #929',
  'Fixes   #929',
  'Fixes\n#929',
  'Fixes iamkun/dayjs#929',
  'Closes: iamkun/dayjs#929',
  'Fixes https://github.com/iamkun/dayjs/issues/929',
  'Resolves: https://github.com/iamkun/dayjs/issues/929',
  'Fixes #929.',
  'Fixes #929, thanks',
  'Fixes #929)',
  'Summary of the change.\n\nFixes #929\n\nMore text here.',
  'Also fixes #928 and fixes #929',
];

const nonClosingTexts = [
  'fixes #9290',
  'fixes #92',
  'fixes #1929',
  'Fixes #929123',
  'fixes iamkun/dayjs#9290',
  'fixes https://github.com/iamkun/dayjs/issues/9290',
  'See #929',
  'Related to #929',
  'Part of #929',
  'Fixes #930',
  'fixes other/repo#929',
  'fixes#929',
  '#929 fixes',
  'breaks #929',
  'Fixes the thing described in 929',
  '',
];

for (const text of closingTexts) {
  for (const where of ['title', 'body']) {
    test(`fetchTimeline: closesIssue is true for ${JSON.stringify(text)} in the ${where}`, async () => {
      const event = where === 'title' ? prEvent({ number: 930, title: text, body: null }) : prEvent({ number: 930, body: text });
      const result = await timelineFor([event]);
      assert.equal(result.linkedPrs[0].closesIssue, true);
    });
  }
}

for (const text of nonClosingTexts) {
  for (const where of ['title', 'body']) {
    test(`fetchTimeline: closesIssue is false for ${JSON.stringify(text)} in the ${where}`, async () => {
      const event = where === 'title' ? prEvent({ number: 930, title: text, body: null }) : prEvent({ number: 930, body: text });
      const result = await timelineFor([event]);
      assert.equal(result.linkedPrs[0].closesIssue, false);
    });
  }
}

test('fetchTimeline: closing keywords are matched against the issue being asked about', async () => {
  const event = prEvent({ number: 930, body: 'Fixes #929' });
  const forOther = await timelineFor([event], 92);
  assert.equal(forOther.linkedPrs[0].closesIssue, false);
  const forThis = await timelineFor([event], 929);
  assert.equal(forThis.linkedPrs[0].closesIssue, true);
  const forShort = await timelineFor([prEvent({ number: 930, body: 'Fixes #92' })], 92);
  assert.equal(forShort.linkedPrs[0].closesIssue, true);
});

test('fetchTimeline: a null body does not break the closing check', async () => {
  const result = await timelineFor([prEvent({ number: 930, title: 'No keywords here', body: null })]);
  assert.equal(result.linkedPrs[0].closesIssue, false);
});

test('fetchTimeline: the same pull request referenced twice appears once, closing if either mention closes', async () => {
  const first = prEvent({ number: 930, body: 'Fixes #929' });
  const second = prEvent({ number: 930, body: 'Also see #929' });
  const forward = await timelineFor([first, second]);
  assert.deepEqual(forward.linkedPrs, [expectedPr(930, { closesIssue: true })]);
  const backward = await timelineFor([second, first]);
  assert.deepEqual(backward.linkedPrs, [expectedPr(930, { closesIssue: true })]);
});

test('fetchTimeline: two non-closing mentions of one pull request stay non-closing', async () => {
  const result = await timelineFor([
    prEvent({ number: 930, body: 'See #929' }),
    prEvent({ number: 930, body: 'Related to #929' }),
  ]);
  assert.deepEqual(result.linkedPrs, [expectedPr(930)]);
});

test('fetchTimeline: pull requests keep first-seen order', async () => {
  const result = await timelineFor([
    prEvent({ number: 940 }),
    prEvent({ number: 931 }),
    prEvent({ number: 940, body: 'Fixes #929' }),
    prEvent({ number: 935 }),
    prEvent({ number: 931 }),
  ]);
  assert.deepEqual(
    result.linkedPrs.map((pr) => pr.number),
    [940, 931, 935],
  );
  assert.equal(result.linkedPrs[0].closesIssue, true);
});

test('fetchTimeline: a cached timeline is returned as cache with the same linked pull requests', async () => {
  const events = await fixture('timeline-929.json');
  await withCacheDir(async (cacheDir) => {
    const first = await fetchTimeline({ number: 929, fetch: always(reply({ body: events })), cacheDir, now: clock(T0) });
    const fetch = failing();
    const second = await fetchTimeline({ number: 929, fetch, cacheDir, now: clock(T0 + HOUR) });
    assert.equal(fetch.calls.length, 0);
    assert.equal(second.outcome, 'cache');
    assert.deepEqual(second.linkedPrs, first.linkedPrs);
  });
});
