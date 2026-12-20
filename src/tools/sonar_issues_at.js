import { checkSonarInput, sonarGet, toIssue } from './sonar_api.js';

const PAGE_SIZE = 500;

/**
 * The SonarQube issues on given lines of one file of a project's main branch (or a named branch): did SonarQube
 * already know about the code a confirmed bug lives in? Read-only, one request.
 *
 * GET <baseUrl>/api/issues/search?componentKeys=<projectKey>:<file>&issueStatuses=OPEN,CONFIRMED,ACCEPTED,FIXED&ps=500
 * (plus &branch=<branch> when given), Authorization: Bearer token. An issue is on a line when its `line` (or its
 * textRange.startLine when it has no line) is one of `lines`.
 *
 * @param {object} input
 * @param {string} input.projectKey
 * @param {string} input.file  Path inside the project, '/'-separated, e.g. 'src/plugin/timezone/index.js'. No '..'
 *   part, not absolute.
 * @param {number[]} input.lines  Non-empty, positive integers.
 * @param {string} [input.branch]  Omitted: the main branch.
 * @param {string} input.token
 * @param {typeof fetch} input.fetch
 * @param {string} [input.baseUrl=SONAR_BASE_URL]
 * @returns {Promise<{ outcome: 'found'|'none'|'unavailable', file: string, lines: number[], issues: Array<{ key: string,
 *   rule: string, severity: string|null, file: string, line: number|null, message: string }>, reason: string|null }>}
 *   'found': at least one issue on those lines; 'none': zero; 'unavailable': the request failed (reason as sonarGet's
 *   error, e.g. 'http_404' for an unknown file, 'network:...') or the body has no issues array ('malformed'). lines:
 *   the input lines, sorted, distinct. reason null unless 'unavailable'.
 * @throws {TypeError} for bad input (as checkSonarInput; file, lines, branch).
 * @example await sonarIssuesAt({ projectKey, file: 'src/plugin/timezone/index.js', lines: [42], token, fetch })
 *   // → { outcome: 'found', file: 'src/plugin/timezone/index.js', lines: [42], issues: [{ rule: 'javascript:S3776', line: 42, ... }], reason: null }
 * @example // nothing flagged there → { outcome: 'none', issues: [], reason: null, ... }
 */
export async function sonarIssuesAt(input) {
  const api = checkSonarInput(input);
  const { file, lines, branch } = input;
  if (typeof file !== 'string' || file === '' || file.startsWith('/') || /^[A-Za-z]:/.test(file)
    || file.split(/[\\/]/).includes('..')) {
    throw new TypeError('file must be a relative path inside the project');
  }
  if (!Array.isArray(lines) || lines.length === 0 || !lines.every((n) => Number.isInteger(n) && n > 0)) {
    throw new TypeError('lines must be a non-empty array of positive integers');
  }
  if (branch !== undefined && (typeof branch !== 'string' || branch === '')) throw new TypeError('branch must be a non-empty string');
  const wanted = [...new Set(lines)].sort((a, b) => a - b);
  const posix = file.replaceAll('\\', '/');
  const base = { file: posix, lines: wanted };
  const res = await sonarGet(api, '/api/issues/search', {
    componentKeys: `${api.projectKey}:${posix}`, issueStatuses: 'OPEN,CONFIRMED,ACCEPTED,FIXED', ps: PAGE_SIZE, branch,
  });
  if (!res.ok) return { outcome: 'unavailable', ...base, issues: [], reason: res.error };
  if (!Array.isArray(res.body.issues)) return { outcome: 'unavailable', ...base, issues: [], reason: 'malformed' };
  const issues = res.body.issues.map(toIssue).filter((issue) => issue && wanted.includes(issue.line));
  return { outcome: issues.length > 0 ? 'found' : 'none', ...base, issues, reason: null };
}
