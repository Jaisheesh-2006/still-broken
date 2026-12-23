import { checkSonarInput, sonarGet, toIssue } from './sonar_api.js';

const SHA = /^[0-9a-f]{40}$/;
const MAX_ISSUES = 100;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isPositiveInt(value) {
  return Number.isInteger(value) && value > 0;
}

/** The PR's last analysis in an api/project_pull_requests/list body: not done while missing or of another commit. */
function analysisOf(body, pullRequest, headSha) {
  const prs = body.pullRequests;
  if (!Array.isArray(prs)) throw new Error('sonar_malformed: pullRequests is not an array');
  const pr = prs.find((p) => p?.key === String(pullRequest));
  if (!pr) return { done: false, note: 'pr_not_analysed' };
  const sha = pr.commit?.sha;
  if (typeof sha !== 'string') return { done: false, note: 'analysis_without_commit' };
  if (sha !== headSha) return { done: false, note: `analysed_other_commit:${sha.slice(0, 12)}`, sha };
  return { done: true, sha };
}

function toCondition(raw) {
  return {
    metric: String(raw?.metricKey ?? ''), status: String(raw?.status ?? ''),
    actual: raw?.actualValue === undefined ? null : String(raw.actualValue),
    threshold: raw?.errorThreshold === undefined ? null : String(raw.errorThreshold),
  };
}

const MAX_CONDITIONS = 10;
const conditionText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * The gate conditions that failed, as the Fixer's retry and the fix record keep them. Pure.
 * @param {unknown} conditions  sonarGate's conditions (anything else counts as []).
 * @returns {Array<{ metric: string, actual: string|null, threshold: string|null }>}  The first 10 entries whose status is
 *   'ERROR' or 'WARN' (the statuses that fail the gate) and whose metric is a non-empty string, in order. metric is cut
 *   to 80 characters, actual and threshold to 40 (whitespace collapsed); a missing or non-string actual or threshold is
 *   null. Plain JSON.
 * @example failedConditions([{ metric: 'new_coverage', status: 'ERROR', actual: '0.0', threshold: '80' }, { metric: 'new_violations', status: 'OK', actual: '0', threshold: '0' }])
 *   // → [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }]
 */
export function failedConditions(conditions) {
  if (!Array.isArray(conditions)) return [];
  const text = (value, max) => (typeof value === 'string' ? conditionText(value, max) : null);
  return conditions
    .filter((c) => (c?.status === 'ERROR' || c?.status === 'WARN') && typeof c.metric === 'string' && c.metric.trim() !== '')
    .slice(0, MAX_CONDITIONS)
    .map((c) => ({ metric: conditionText(c.metric, 80), actual: text(c.actual, 40), threshold: text(c.threshold, 40) }));
}

/**
 * One failed gate condition in words, the same in the Fixer's retry_reason and in the morning report. Pure.
 * @param {{ metric: string, actual?: string|null, threshold?: string|null }} condition  As failedConditions gives.
 * @returns {string} '<metric> <actual> (needs <threshold>)'; 'not computed' for a null or missing actual; without
 *   ' (needs <threshold>)' when threshold is null or missing. Whitespace collapsed.
 * @example describeCondition({ metric: 'new_coverage', actual: '0.0', threshold: '80' })  // → 'new_coverage 0.0 (needs 80)'
 * @example describeCondition({ metric: 'new_coverage', actual: null, threshold: null })  // → 'new_coverage not computed'
 */
export function describeCondition(condition) {
  const actual = typeof condition?.actual === 'string' && condition.actual.trim() !== '' ? conditionText(condition.actual, 40) : 'not computed';
  const threshold = typeof condition?.threshold === 'string' && condition.threshold.trim() !== '' ? ` (needs ${conditionText(condition.threshold, 40)})` : '';
  return `${conditionText(condition?.metric, 80)} ${actual}${threshold}`;
}

/**
 * Reads the SonarQube verdict on one pull request of the fork, for its exact head commit, polling until the analysis
 * of that commit is there (the Free plan has no webhooks). The gate counts only together with the PR's open issues,
 * because the Sonar way gate passed a test SonarQube flagged with S2699 (fork PR #4).
 *
 * Each poll, in order (Authorization: Bearer token; never a model's word):
 *   1. GET <baseUrl>/api/project_pull_requests/list?project=<projectKey>: the entry whose key is String(pullRequest),
 *      and its commit.sha. Missing, without a commit, or another sha → not ready: sleep(intervalMs) and poll again.
 *   2. GET /api/qualitygates/project_status?projectKey=<k>&pullRequest=<n>: projectStatus.status.
 *   3. GET /api/issues/search?componentKeys=<k>&pullRequest=<n>&issueStatuses=OPEN&ps=100: the issues.
 *   A failed request (network, non-2xx, not JSON) is not ready either, except HTTP 401 and 403, which throw.
 *   The poll stops with 'timeout' once now() - start >= timeoutMs before a sleep.
 *
 * Outcome (first rule that applies, once the head commit is analysed):
 *   failed 'not_computed'   status 'NONE' or missing ("not computed" counts as failed).
 *   failed 'gate_<status>'  status other than 'OK', lower-cased: 'gate_error', 'gate_warn'.
 *   failed 'new_issues'     the gate is OK but the PR has at least one open issue.
 *   passed 'ok'             the gate is OK and the PR has zero open issues.
 *   timeout 'timeout'       the head commit's analysis was not found in time (gateStatus null, issues []).
 *
 * @param {object} input
 * @param {string} input.projectKey  e.g. FORK_PROJECT_KEY.
 * @param {number} input.pullRequest  The PR number (a positive integer).
 * @param {string} input.headSha  The PR's head commit: 40 lower-case hex characters.
 * @param {string} input.token  SONAR_TOKEN.
 * @param {typeof fetch} input.fetch
 * @param {() => number} [input.now=Date.now]
 * @param {(ms: number) => Promise<void>} [input.sleep]  Default: a real timer.
 * @param {number} [input.timeoutMs=1800000]  Positive integer (30 minutes: the fork's CI runs the scan last).
 * @param {number} [input.intervalMs=30000]  Positive integer.
 * @param {string} [input.baseUrl=SONAR_BASE_URL]
 * @returns {Promise<{ outcome: 'passed'|'failed'|'timeout', reason: string, gateStatus: string|null,
 *   analysedSha: string|null, conditions: Array<{ metric: string, status: string, actual: string|null,
 *   threshold: string|null }>, issues: Array<{ key: string, rule: string, severity: string|null, file: string,
 *   line: number|null, message: string }>, issueCount: number, polls: number, lastNote: string|null, summary: string }>}
 *   Plain JSON. conditions: projectStatus.conditions mapped from SonarQube's names (metricKey → metric, status,
 *   actualValue → actual, errorThreshold → threshold; a missing value is null); issues: at most 100, messages clipped to 300 characters;
 *   issueCount: the response's total (paging.total, else total, else issues.length). lastNote: why the last poll was
 *   not ready (e.g. 'pr_not_analysed', 'analysed_other_commit:<12 hex>', 'pr_list:http_502'), null once ready.
 *   summary: 'passed', 'failed <reason>: <rule>@<file>:<line>, ...' (rules of the first 5 issues; a missing line is
 *   '-'), just 'failed <reason>' when there are no issues, or 'timeout <lastNote>'.
 * @throws {TypeError} for bad input (as checkSonarInput, and pullRequest, headSha, now, sleep, timeoutMs, intervalMs).
 * @throws {Error} 'sonar_unauthorized:<status>' on HTTP 401/403; 'sonar_malformed:<what>' when a 2xx body has the
 *   wrong shape (pullRequests or issues not an array).
 * @example await sonarGate({ projectKey: FORK_PROJECT_KEY, pullRequest: 12, headSha, token, fetch })
 *   // → { outcome: 'passed', reason: 'ok', gateStatus: 'OK', analysedSha: headSha, issues: [], issueCount: 0, polls: 1, summary: 'passed', ... }
 * @example // gate OK, one S2699 → { outcome: 'failed', reason: 'new_issues', issues: [{ rule: 'javascript:S2699', file: 'test/nightshift/issue-4.test.js', line: 3, ... }], summary: 'failed new_issues: javascript:S2699@test/nightshift/issue-4.test.js:3' }
 * @example // never analysed → { outcome: 'timeout', reason: 'timeout', gateStatus: null, lastNote: 'pr_not_analysed', summary: 'timeout pr_not_analysed', ... }
 */
export async function sonarGate(input) {
  const api = checkSonarInput(input);
  const {
    pullRequest, headSha, now = Date.now, sleep = defaultSleep, timeoutMs = 1_800_000, intervalMs = 30_000,
  } = input;
  if (!isPositiveInt(pullRequest)) throw new TypeError('pullRequest must be a positive integer');
  if (typeof headSha !== 'string' || !SHA.test(headSha)) throw new TypeError('headSha must be 40 lower-case hex characters');
  if (typeof now !== 'function' || typeof sleep !== 'function') throw new TypeError('now and sleep must be functions');
  if (!isPositiveInt(timeoutMs) || !isPositiveInt(intervalMs)) throw new TypeError('timeoutMs and intervalMs must be positive integers');

  const guarded = async (apiPath, params) => {
    const res = await sonarGet(api, apiPath, params);
    if (!res.ok && (res.status === 401 || res.status === 403)) throw new Error(`sonar_unauthorized:${res.status}`);
    return res;
  };
  const started = now();
  let polls = 0;
  for (;;) {
    polls += 1;
    const ready = await readOnce({ guarded, projectKey: api.projectKey, pullRequest, headSha });
    if (ready.done) return { ...ready.result, polls, lastNote: null };
    const lastNote = ready.note;
    if (now() - started >= timeoutMs) {
      return {
        outcome: 'timeout', reason: 'timeout', gateStatus: null, analysedSha: null, conditions: [], issues: [],
        issueCount: 0, polls, lastNote, summary: `timeout ${lastNote}`,
      };
    }
    await sleep(intervalMs);
  }
}

async function readOnce({ guarded, projectKey, pullRequest, headSha }) {
  const listed = await guarded('/api/project_pull_requests/list', { project: projectKey });
  if (!listed.ok) return { done: false, note: `pr_list:${listed.error}` };
  const analysis = analysisOf(listed.body, pullRequest, headSha);
  if (!analysis.done) return analysis;
  const gate = await guarded('/api/qualitygates/project_status', { projectKey, pullRequest });
  if (!gate.ok) return { done: false, note: `gate:${gate.error}` };
  const found = await guarded('/api/issues/search', {
    componentKeys: projectKey, pullRequest, issueStatuses: 'OPEN', ps: MAX_ISSUES,
  });
  if (!found.ok) return { done: false, note: `issues:${found.error}` };
  if (!Array.isArray(found.body.issues)) throw new Error('sonar_malformed: issues is not an array');
  const issues = found.body.issues.map(toIssue).filter(Boolean).slice(0, MAX_ISSUES);
  let issueCount = issues.length;
  if (Number.isInteger(found.body.paging?.total)) issueCount = found.body.paging.total;
  else if (Number.isInteger(found.body.total)) issueCount = found.body.total;
  const status = typeof gate.body.projectStatus?.status === 'string' ? gate.body.projectStatus.status : null;
  const conditions = Array.isArray(gate.body.projectStatus?.conditions) ? gate.body.projectStatus.conditions.map(toCondition) : [];
  let outcome = 'passed';
  let reason = 'ok';
  if (status === null || status === 'NONE') [outcome, reason] = ['failed', 'not_computed'];
  else if (status !== 'OK') [outcome, reason] = ['failed', `gate_${status.toLowerCase()}`];
  else if (issueCount > 0) [outcome, reason] = ['failed', 'new_issues'];
  const where = issues.slice(0, 5).map((i) => `${i.rule}@${i.file}:${i.line ?? '-'}`).join(', ');
  const summary = outcome === 'passed' ? 'passed' : `failed ${reason}${where ? `: ${where}` : ''}`;
  return {
    done: true,
    result: { outcome, reason, gateStatus: status, analysedSha: analysis.sha, conditions, issues, issueCount, summary },
  };
}
