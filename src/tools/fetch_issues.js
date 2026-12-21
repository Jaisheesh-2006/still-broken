import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GITHUB_API, UPSTREAM_REPO } from './dayjs.js';
import { renameWithRetry } from './rename_retry.js';

const DAY = 24 * 60 * 60 * 1000;
const CLOSING = 'close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved';

/*
 * Issue (plain JSON): { number: positive integer, title: string, body: string ('' when GitHub gives null),
 *   createdAt: string (GitHub's created_at), labels: string[] (label names), state: string, url: string (html_url) }
 *
 * Shared rules for fetchIssues, fetchIssue and fetchTimeline:
 * - Requests go to https://api.github.com with headers: accept 'application/vnd.github+json',
 *   'x-github-api-version' '2022-11-28', 'user-agent' 'still-broken', and authorization 'Bearer <token>' ONLY when
 *   token is a non-empty string.
 * - Cache: a cached result younger than maxAgeMs (by now(); default 24 hours) is returned with outcome 'cache' and
 *   fetch is NOT called. Cache files live under `<cacheDir>/github/`.
 * - Rate limit: status 429, or status 403 with header x-ratelimit-remaining '0' → outcome 'rate_limited' (never throws),
 *   resetAt = header x-ratelimit-reset (epoch SECONDS) as an ISO string, or null without that header. The data then
 *   comes from the cache if one exists (any age), else it is empty ([] / null) and fetchedAt is null.
 * - fetch rejecting, or any other non-ok status: if a cache exists (any age) → outcome 'stale_cache' with the cached
 *   data; otherwise the call rejects with an Error.
 * - A successful fetch writes the cache and returns outcome 'network', fetchedAt = new Date(now()).toISOString(),
 *   resetAt null. A malformed body rejects with an Error and leaves any existing cache file unchanged.
 */

function headers(token) {
  const out = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': 'still-broken',
  };
  if (typeof token === 'string' && token !== '') out.authorization = `Bearer ${token}`;
  return out;
}

function checkCommon(input) {
  if (typeof input?.fetch !== 'function') throw new TypeError('fetch is required');
  if (typeof input.cacheDir !== 'string' || input.cacheDir === '') throw new TypeError('cacheDir is required');
}

function checkNumber(number) {
  if (!Number.isInteger(number) || number <= 0) throw new TypeError(`number must be a positive integer, got ${number}`);
}

async function readCache(file) {
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'));
    return cached && typeof cached.fetchedAt === 'string' && 'data' in cached ? cached : null;
  } catch {
    return null;
  }
}

async function writeCache(file, fetchedAt, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(temp, JSON.stringify({ fetchedAt, data }), 'utf8');
    await renameWithRetry(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function isRateLimited(response) {
  if (response.status === 429) return true;
  return response.status === 403 && response.headers?.get?.('x-ratelimit-remaining') === '0';
}

function resetAtOf(response) {
  const reset = response.headers?.get?.('x-ratelimit-reset');
  if (reset === null || reset === undefined || reset === '') return null;
  const seconds = Number(reset);
  return Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;
}

/** Throws unless an issue item from GitHub has the fields we use. Returns the plain Issue. */
function toIssue(item) {
  const bad = (field) => new Error(`GitHub issue is malformed: ${field}`);
  if (item === null || typeof item !== 'object' || Array.isArray(item)) throw bad('not an object');
  if (!Number.isInteger(item.number) || item.number <= 0) throw bad('number');
  if (typeof item.title !== 'string') throw bad('title');
  if (item.body !== null && typeof item.body !== 'string') throw bad('body');
  if (typeof item.created_at !== 'string') throw bad('created_at');
  if (!Array.isArray(item.labels)) throw bad('labels');
  const labels = item.labels.map((label) => {
    if (typeof label === 'string') return label;
    if (label && typeof label === 'object' && typeof label.name === 'string') return label.name;
    throw bad('labels');
  });
  if (typeof item.state !== 'string') throw bad('state');
  if (typeof item.html_url !== 'string') throw bad('html_url');
  return {
    number: item.number,
    title: item.title,
    body: item.body ?? '',
    createdAt: item.created_at,
    labels,
    state: item.state,
    url: item.html_url,
  };
}

/**
 * Runs the shared cache / rate-limit / network rules around `load`.
 * `load(get)` fetches with `get(url)` and returns { data } or { notFound: true } or { rateLimited: response }.
 */
async function cached({ input, cacheName, empty, load }) {
  const { fetch, cacheDir, token, now = Date.now, maxAgeMs = DAY } = input;
  const file = path.join(cacheDir, 'github', cacheName);
  const cache = await readCache(file);
  if (cache && now() - new Date(cache.fetchedAt).getTime() < maxAgeMs) {
    return { outcome: 'cache', fetchedAt: cache.fetchedAt, resetAt: null, data: cache.data };
  }
  const get = (url) => fetch(url, { headers: headers(token) });
  let loaded;
  try {
    loaded = await load(get);
  } catch (error) {
    if (error.malformed) throw error;
    if (cache) return { outcome: 'stale_cache', fetchedAt: cache.fetchedAt, resetAt: null, data: cache.data };
    throw new Error(`GitHub request failed: ${error.message}`, { cause: error });
  }
  if (loaded.rateLimited) {
    const resetAt = resetAtOf(loaded.rateLimited);
    if (cache) return { outcome: 'rate_limited', fetchedAt: cache.fetchedAt, resetAt, data: cache.data };
    return { outcome: 'rate_limited', fetchedAt: null, resetAt, data: empty };
  }
  if (loaded.notFound) return { outcome: 'not_found', fetchedAt: null, resetAt: null, data: empty };
  const fetchedAt = new Date(now()).toISOString();
  await writeCache(file, fetchedAt, loaded.data);
  return { outcome: 'network', fetchedAt, resetAt: null, data: loaded.data };
}

/** Fetches one URL; returns the response, or throws for a non-ok status that isn't a rate limit or 404. */
async function request(get, url, { allow404 = false } = {}) {
  const response = await get(url);
  if (isRateLimited(response)) return { rateLimited: response };
  if (allow404 && response.status === 404) return { notFound: true };
  if (!response.ok) throw new Error(`GitHub responded ${response.status} for ${url}`);
  return { body: await response.json() };
}

function malformed(message) {
  const error = new Error(message);
  error.malformed = true;
  return error;
}

function asMalformed(fn) {
  try {
    return fn();
  } catch (error) {
    throw malformed(error.message);
  }
}

/**
 * Lists the open issues of iamkun/dayjs.
 * @param {{ token?: string, fetch: typeof fetch, cacheDir: string, now?: () => number, maxAgeMs?: number, maxPages?: number }} input
 *   maxPages defaults to 20.
 * @returns {Promise<{ outcome: 'network'|'cache'|'stale_cache'|'rate_limited', fetchedAt: string|null, resetAt: string|null, issues: Issue[] }>}
 * - GET https://api.github.com/repos/iamkun/dayjs/issues?state=open&per_page=100&page=<n> for n = 1, 2, ... until a
 *   page returns fewer than 100 items or maxPages pages have been read. Results are concatenated in order.
 * - Items that have a `pull_request` key are pull requests and are dropped.
 * - Malformed (rejects): a page body that is not an array, or an issue item with a missing or wrongly typed field.
 * - If any page is rate limited, pages already read are discarded and the rate-limit rule applies.
 * @example await fetchIssues({ token, fetch, cacheDir })  // → { outcome: 'network', fetchedAt: '...', resetAt: null, issues: [...] }
 */
export async function fetchIssues(input) {
  checkCommon(input);
  const { maxPages = 20 } = input;
  const result = await cached({
    input,
    cacheName: 'issues-open.json',
    empty: [],
    load: async (get) => {
      const issues = [];
      for (let page = 1; page <= maxPages; page += 1) {
        const url = `${GITHUB_API}/repos/${UPSTREAM_REPO}/issues?state=open&per_page=100&page=${page}`;
        const res = await request(get, url);
        if (res.rateLimited) return res;
        if (!Array.isArray(res.body)) throw malformed('GitHub issues page is not an array');
        for (const item of res.body) {
          if (item && typeof item === 'object' && 'pull_request' in item) continue;
          issues.push(asMalformed(() => toIssue(item)));
        }
        if (res.body.length < 100) break;
      }
      return { data: issues };
    },
  });
  return { outcome: result.outcome, fetchedAt: result.fetchedAt, resetAt: result.resetAt, issues: result.data };
}

/**
 * Reads one issue.
 * @param {{ number: number, token?: string, fetch: typeof fetch, cacheDir: string, now?: () => number, maxAgeMs?: number }} input
 * @returns {Promise<{ outcome: 'network'|'cache'|'stale_cache'|'rate_limited'|'not_found', fetchedAt: string|null, resetAt: string|null, issue: Issue|null }>}
 * - GET https://api.github.com/repos/iamkun/dayjs/issues/<number>. Cached per issue number.
 * - Status 404, or an item that has a `pull_request` key → outcome 'not_found', issue null, fetchedAt null; not cached.
 * - Malformed body (rejects): not an object, or the Issue fields as for fetchIssues.
 * @throws {TypeError} (rejects, no fetch) when number is not a positive integer.
 * @example await fetchIssue({ number: 929, fetch, cacheDir })  // → { outcome: 'network', issue: { number: 929, ... }, ... }
 */
export async function fetchIssue(input) {
  checkCommon(input);
  checkNumber(input.number);
  const result = await cached({
    input,
    cacheName: `issue-${input.number}.json`,
    empty: null,
    load: async (get) => {
      const res = await request(get, `${GITHUB_API}/repos/${UPSTREAM_REPO}/issues/${input.number}`, { allow404: true });
      if (res.rateLimited || res.notFound) return res;
      const body = res.body;
      if (body && typeof body === 'object' && !Array.isArray(body) && 'pull_request' in body) return { notFound: true };
      return { data: asMalformed(() => toIssue(body)) };
    },
  });
  return { outcome: result.outcome, fetchedAt: result.fetchedAt, resetAt: result.resetAt, issue: result.data };
}

/** True when text has a closing keyword for issue `number` of iamkun/dayjs. */
function closes(text, number) {
  const ref = `(?:#|iamkun\\/dayjs#|https:\\/\\/github\\.com\\/iamkun\\/dayjs\\/issues\\/)${number}(?!\\d)`;
  return new RegExp(`\\b(?:${CLOSING}):?\\s+${ref}`, 'i').test(text);
}

const MENTION = /(?<![\w/#])#(\d+)(?!\w)|(?<![\w/-])iamkun\/dayjs#(\d+)(?!\w)|https:\/\/github\.com\/iamkun\/dayjs\/issues\/(\d+)(?!\d)/gi;

/**
 * The iamkun/dayjs issue numbers a text mentions: '#596', 'iamkun/dayjs#596' or the issue's GitHub URL. Pure.
 * @param {string} text
 * @returns {number[]} Distinct, ascending. Another repository's 'owner/repo#596' doesn't count. A number may be a pull
 *   request's: GitHub writes both the same way.
 * @throws {TypeError} when text is not a string.
 * @example mentionsIn('Same as issue #1237; see other/repo#5')  // → [1237]
 */
export function mentionsIn(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const numbers = [...text.matchAll(MENTION)].map((m) => Number(m[1] ?? m[2] ?? m[3])).filter((n) => Number.isSafeInteger(n) && n > 0);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/**
 * The issues linked to one issue on GitHub, from its timeline: those a comment mentions, and those that mention it.
 * @param {{ number: number, token?: string, fetch: typeof fetch, cacheDir: string, now?: () => number, maxAgeMs?: number }} input
 * @returns {Promise<{ outcome: 'network'|'cache'|'stale_cache'|'rate_limited'|'not_found', fetchedAt: string|null, resetAt: string|null,
 *   links: number[] }>}  links: distinct, ascending, never the issue itself.
 * - GET https://api.github.com/repos/iamkun/dayjs/issues/<number>/timeline?per_page=100 (one page). Cached per issue, apart
 *   from fetchTimeline's cache.
 * - 'commented' events: mentionsIn(body). 'cross-referenced' events: source.issue.number when it is an issue (no
 *   `pull_request` key) whose html_url is under https://github.com/iamkun/dayjs/.
 * - Status 404 → 'not_found', links []. Malformed (rejects): a body that is not an array.
 * @throws {TypeError} (rejects, no fetch) when number is not a positive integer.
 * @example await fetchLinks({ number: 596, fetch, cacheDir })  // a comment says 'Same as issue #1237' → { outcome: 'network', links: [1237], ... }
 */
export async function fetchLinks(input) {
  checkCommon(input);
  checkNumber(input.number);
  const { number } = input;
  const result = await cached({
    input,
    cacheName: `links-${number}.json`,
    empty: [],
    load: async (get) => {
      const res = await request(get, `${GITHUB_API}/repos/${UPSTREAM_REPO}/issues/${number}/timeline?per_page=100`, { allow404: true });
      if (res.rateLimited || res.notFound) return res;
      if (!Array.isArray(res.body)) throw malformed('GitHub timeline is not an array');
      const links = new Set();
      for (const event of res.body) {
        if (event?.event === 'commented' && typeof event.body === 'string') mentionsIn(event.body).forEach((n) => links.add(n));
        const source = event?.event === 'cross-referenced' ? event.source?.issue : null;
        if (source && typeof source === 'object' && !('pull_request' in source) && Number.isInteger(source.number) && source.number > 0
          && String(source.html_url ?? '').startsWith(`https://github.com/${UPSTREAM_REPO}/`)) links.add(source.number);
      }
      links.delete(number);
      return { data: [...links].sort((a, b) => a - b) };
    },
  });
  return { outcome: result.outcome, fetchedAt: result.fetchedAt, resetAt: result.resetAt, links: result.data };
}

/**
 * Finds pull requests that mention one issue, from its timeline.
 * @param {{ number: number, token?: string, fetch: typeof fetch, cacheDir: string, now?: () => number, maxAgeMs?: number }} input
 * @returns {Promise<{ outcome: 'network'|'cache'|'stale_cache'|'rate_limited'|'not_found', fetchedAt: string|null, resetAt: string|null,
 *   linkedPrs: Array<{ number: number, state: string, merged: boolean, url: string, closesIssue: boolean }> }>}
 * - GET https://api.github.com/repos/iamkun/dayjs/issues/<number>/timeline?per_page=100 (one page). Cached per issue.
 * - Status 404 → 'not_found', linkedPrs [], fetchedAt null.
 * - Only 'cross-referenced' events whose source.issue has a `pull_request` key count. closesIssue = the PR's title or
 *   body has close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved (case-insensitive), an optional ':',
 *   whitespace, then '#<n>', 'iamkun/dayjs#<n>' or 'https://github.com/iamkun/dayjs/issues/<n>', not followed by a digit.
 * - The same PR referenced twice appears once (closesIssue true if either mention closes it), in first-seen order.
 * - Malformed (rejects): body not an array, or a cross-referenced PR event whose source.issue.number is not a positive integer.
 * @throws {TypeError} (rejects, no fetch) when number is not a positive integer.
 * @example await fetchTimeline({ number: 929, fetch, cacheDir })  // → { outcome: 'network', linkedPrs: [], ... }
 */
export async function fetchTimeline(input) {
  checkCommon(input);
  checkNumber(input.number);
  const { number } = input;
  const result = await cached({
    input,
    cacheName: `timeline-${number}.json`,
    empty: [],
    load: async (get) => {
      const url = `${GITHUB_API}/repos/${UPSTREAM_REPO}/issues/${number}/timeline?per_page=100`;
      const res = await request(get, url, { allow404: true });
      if (res.rateLimited || res.notFound) return res;
      if (!Array.isArray(res.body)) throw malformed('GitHub timeline is not an array');
      const byNumber = new Map();
      for (const event of res.body) {
        const source = event?.source?.issue;
        if (event?.event !== 'cross-referenced' || !source || typeof source !== 'object' || !('pull_request' in source)) continue;
        if (!Number.isInteger(source.number) || source.number <= 0) throw malformed('timeline PR number is malformed');
        const text = `${source.title ?? ''}\n${source.body ?? ''}`;
        const pr = {
          number: source.number,
          state: String(source.state ?? ''),
          merged: typeof source.pull_request?.merged_at === 'string' && source.pull_request.merged_at !== '',
          url: String(source.html_url ?? ''),
          closesIssue: closes(text, number),
        };
        const seen = byNumber.get(pr.number);
        if (seen) seen.closesIssue = seen.closesIssue || pr.closesIssue;
        else byNumber.set(pr.number, pr);
      }
      return { data: [...byNumber.values()] };
    },
  });
  return { outcome: result.outcome, fetchedAt: result.fetchedAt, resetAt: result.resetAt, linkedPrs: result.data };
}
