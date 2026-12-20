/** SonarQube Cloud's web API root. */
export const SONAR_BASE_URL = 'https://sonarcloud.io';

/** The dayjs fork's SonarQube project (its sonar-project.properties). */
export const FORK_PROJECT_KEY = 'Jaisheesh-2006_dayjs-nightshift';

const KEY = /^[A-Za-z0-9_.:-]+$/;

/**
 * Checks the inputs every SonarQube tool shares. Pure.
 * @param {{ projectKey: string, token: string, fetch: Function, baseUrl?: string }} input
 * @returns {{ projectKey: string, token: string, fetch: Function, baseUrl: string }}  baseUrl defaults to
 *   SONAR_BASE_URL, without a trailing '/'.
 * @throws {TypeError} projectKey not made of letters, digits, '_', '.', ':' and '-'; token not a non-empty string;
 *   fetch not a function; baseUrl not an http(s) URL.
 * @example checkSonarInput({ projectKey: 'a_b', token: 't', fetch })  // → { projectKey: 'a_b', token: 't', fetch, baseUrl: 'https://sonarcloud.io' }
 */
export function checkSonarInput(input) {
  const { projectKey, token, fetch, baseUrl = SONAR_BASE_URL } = input ?? {};
  if (typeof projectKey !== 'string' || !KEY.test(projectKey)) throw new TypeError('projectKey must be a SonarQube project key');
  if (typeof token !== 'string' || token === '') throw new TypeError('token must be a non-empty string');
  if (typeof fetch !== 'function') throw new TypeError('fetch must be a function');
  if (typeof baseUrl !== 'string' || !/^https?:\/\/[^\s/]+/.test(baseUrl)) throw new TypeError('baseUrl must be an http(s) URL');
  let end = baseUrl.length;
  while (end > 0 && baseUrl[end - 1] === '/') end -= 1;
  return { projectKey, token, fetch, baseUrl: baseUrl.slice(0, end) };
}

/**
 * One GET to the SonarQube web API. Network failures and HTTP errors are values, so a polling caller can go on.
 * @param {{ baseUrl: string, token: string, fetch: Function }} api  As checkSonarInput returns.
 * @param {string} apiPath  e.g. '/api/qualitygates/project_status'.
 * @param {Record<string, string|number|undefined>} params  Undefined values are left out.
 * @returns {Promise<{ ok: true, status: number, body: object } | { ok: false, status: number|null, error: string }>}
 *   ok false: fetch rejected (status null, error 'network:<message>'), a non-2xx status (error 'http_<status>'), or
 *   a 2xx body that is not a JSON object (error 'not_json'). The token goes in an `Authorization: Bearer` header,
 *   never in the URL or an error.
 * @example await sonarGet(api, '/api/issues/search', { componentKeys: 'k', pullRequest: 4 })  // → { ok: true, status: 200, body: { issues: [...] } }
 */
export async function sonarGet(api, apiPath, params) {
  const url = new URL(`${api.baseUrl}${apiPath}`);
  for (const [name, value] of Object.entries(params ?? {})) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }
  let response;
  try {
    response = await api.fetch(url.toString(), { headers: { Authorization: `Bearer ${api.token}`, Accept: 'application/json' } });
  } catch (error) {
    return { ok: false, status: null, error: `network:${error?.message ?? error}` };
  }
  if (!response?.ok) return { ok: false, status: response?.status ?? null, error: `http_${response?.status}` };
  try {
    const body = await response.json();
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return { ok: false, status: response.status, error: 'not_json' };
    return { ok: true, status: response.status, body };
  } catch {
    return { ok: false, status: response.status, error: 'not_json' };
  }
}

/** The file part of a SonarQube component key ('<project>:<path>' → '<path>'); the key itself when it has no ':'. */
export function fileOfComponent(component) {
  const text = String(component ?? '');
  const at = text.indexOf(':');
  return at === -1 ? text : text.slice(at + 1);
}

/**
 * The plain view of one issue from api/issues/search. Pure.
 * @param {object} raw  One element of the response's `issues`.
 * @returns {{ key: string, rule: string, severity: string|null, file: string, line: number|null, message: string } | null}
 *   null when raw has no string key, rule or component (a malformed item).
 */
export function toIssue(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const { key, rule, component, severity, line, message, textRange } = raw;
  if (typeof key !== 'string' || typeof rule !== 'string' || typeof component !== 'string') return null;
  let at = null;
  if (Number.isInteger(line)) at = line;
  else if (Number.isInteger(textRange?.startLine)) at = textRange.startLine;
  return {
    key, rule, severity: typeof severity === 'string' ? severity : null, file: fileOfComponent(component), line: at,
    message: typeof message === 'string' ? message.slice(0, 300) : '',
  };
}
