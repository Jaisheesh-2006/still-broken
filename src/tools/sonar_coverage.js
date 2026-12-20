import { checkSonarInput, sonarGet } from './sonar_api.js';

async function coverageOf(api, scope) {
  const res = await sonarGet(api, '/api/measures/component', { component: api.projectKey, metricKeys: 'coverage', ...scope });
  if (!res.ok) return { value: null, note: res.error };
  const measures = res.body.component?.measures;
  if (!Array.isArray(measures)) return { value: null, note: 'malformed' };
  const raw = measures.find((m) => m?.metric === 'coverage')?.value;
  const value = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
  return Number.isFinite(value) ? { value, note: null } : { value: null, note: 'no_coverage' };
}

/**
 * Line coverage of the project's main branch ("before") and of one pull request ("after"), so the morning report can
 * show what the regression tests added. Read-only: two requests,
 * GET <baseUrl>/api/measures/component?component=<projectKey>&metricKeys=coverage (main branch), and the same with
 * &pullRequest=<n>. Authorization: Bearer token.
 *
 * @param {{ projectKey: string, pullRequest: number, token: string, fetch: typeof fetch, baseUrl?: string }} input
 * @returns {Promise<{ outcome: 'ok'|'unavailable', before: number|null, after: number|null, change: number|null,
 *   reason: string|null }>}
 *   before/after: the 'coverage' measure as a number (percent, e.g. 99.4), null when it can't be read. change =
 *   after - before rounded to 2 decimals when both are numbers, else null. 'ok' when both are numbers; otherwise
 *   'unavailable' with reason '<before|after>:<why>' for the first missing one (why: sonarGet's error such as 'http_404',
 *   'malformed' for a body without component.measures, 'no_coverage' when the measure is absent or not a number).
 * @throws {TypeError} for bad input (as checkSonarInput; pullRequest not a positive integer).
 * @example await sonarCoverage({ projectKey, pullRequest: 12, token, fetch })
 *   // → { outcome: 'ok', before: 99.1, after: 99.3, change: 0.2, reason: null }
 * @example // PR not analysed → { outcome: 'unavailable', before: 99.1, after: null, change: null, reason: 'after:http_404' }
 */
export async function sonarCoverage(input) {
  const api = checkSonarInput(input);
  const { pullRequest } = input;
  if (!Number.isInteger(pullRequest) || pullRequest <= 0) throw new TypeError('pullRequest must be a positive integer');
  const before = await coverageOf(api, {});
  const after = await coverageOf(api, { pullRequest });
  if (before.value === null || after.value === null) {
    const reason = before.value === null ? `before:${before.note}` : `after:${after.note}`;
    return { outcome: 'unavailable', before: before.value, after: after.value, change: null, reason };
  }
  const change = Math.round((after.value - before.value) * 100) / 100;
  return { outcome: 'ok', before: before.value, after: after.value, change, reason: null };
}
