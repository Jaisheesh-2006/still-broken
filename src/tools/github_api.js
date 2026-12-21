/** Our dayjs fork: the only repository the night agents write to. */
export const FORK_REPO = 'Jaisheesh-2006/dayjs-nightshift';

/** The fork's integration branch: agent PRs go into it (SonarQube's Free plan analyses PRs into the main branch). */
export const FORK_BASE = 'dev';

const API = 'https://api.github.com';
const REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
/** Never written to, whatever a caller passes (AGENTS.md: nothing is posted to iamkun/dayjs). */
const UPSTREAM_OWNER = 'iamkun';

/**
 * Checks the inputs every GitHub write tool shares. Pure.
 * @param {{ forkRepo?: string, token: string, fetch: Function }} input
 * @returns {{ repo: string, token: string, fetch: Function }}  repo: forkRepo, default FORK_REPO.
 * @throws {TypeError} forkRepo not 'owner/name'; token not a non-empty string; fetch not a function.
 * @throws {Error} 'upstream_refused' when forkRepo's owner is iamkun (any case): the tools never write upstream.
 * @example checkGithubInput({ token: 't', fetch })  // → { repo: 'Jaisheesh-2006/dayjs-nightshift', token: 't', fetch }
 * @example checkGithubInput({ forkRepo: 'iamkun/dayjs', token: 't', fetch })  // throws Error('upstream_refused')
 */
export function checkGithubInput(input) {
  const { forkRepo = FORK_REPO, token, fetch } = input ?? {};
  if (typeof forkRepo !== 'string' || !REPO.test(forkRepo)) throw new TypeError('forkRepo must be owner/name');
  if (forkRepo.split('/')[0].toLowerCase() === UPSTREAM_OWNER) throw new Error('upstream_refused');
  if (typeof token !== 'string' || token === '') throw new TypeError('token must be a non-empty string');
  if (typeof fetch !== 'function') throw new TypeError('fetch must be a function');
  return { repo: forkRepo, token, fetch };
}

/**
 * One request to the GitHub REST API for the checked repository. HTTP errors are values; a network failure rejects.
 * @param {{ repo: string, token: string, fetch: Function }} api  As checkGithubInput returns.
 * @param {string} method  'GET', 'POST', 'PATCH' or 'PUT'.
 * @param {string} repoPath  Path under /repos/<repo>, starting with '/', e.g. '/pulls?state=all'.
 * @param {object} [body]  Sent as JSON.
 * @returns {Promise<{ ok: boolean, status: number, body: unknown }>}  body: the parsed JSON, or null when the response
 *   has none. The token travels only in the Authorization header.
 * @throws {Error} 'github_network:<message>' when fetch rejects; 'github_unauthorized:<status>' on 401 or 403 (a
 *   misconfigured token must stop the night, not look like a weak test).
 */
export async function githubRequest(api, method, repoPath, body) {
  let response;
  try {
    response = await api.fetch(`${API}/repos/${api.repo}${repoPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${api.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw new Error(`github_network:${error?.message ?? error}`, { cause: error });
  }
  if (response.status === 401 || response.status === 403) throw new Error(`github_unauthorized:${response.status}`);
  let parsed;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { ok: Boolean(response.ok), status: response.status, body: parsed };
}

/**
 * Throws unless the reply was 2xx, naming the status, so a GitHub outage reads as one and the step's retry runs it again
 * (#1424: a failed reply was reported as a malformed body). Call it before expectShape; a caller that expects a status
 * (404 for a missing branch, 405 or 409 for a merge) handles that one first.
 * @param {{ ok: boolean, status: number }} res  githubRequest's result.
 * @param {string} what  What was asked for, e.g. 'pull'.
 * @returns {void}
 * @throws {Error} 'github_http:<status>:<what>' when res.ok is false.
 * @example expectOk({ ok: false, status: 502, body: null }, 'pull')  // throws Error('github_http:502:pull')
 * @example expectOk({ ok: true, status: 200, body: {} }, 'pull')  // → undefined
 */
export function expectOk(res, what) {
  if (!res.ok) throw new Error(`github_http:${res.status}:${what}`);
}

/**
 * Throws 'github_malformed:<what>' unless `check` holds: every 2xx body is validated before it is used. Only for the
 * body of a 2xx reply; expectOk has already thrown for any other.
 */
export function expectShape(check, what) {
  if (!check) throw new Error(`github_malformed:${what}`);
}
