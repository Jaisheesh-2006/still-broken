import { checkGithubInput, expectShape, githubRequest } from './github_api.js';

const SHA = /^[0-9a-f]{40}$/;
const GOOD = new Set(['success', 'neutral', 'skipped']);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The CI result of one commit of the fork, from its GitHub check runs. Read-only, one request:
 * GET /repos/<fork>/commits/<sha>/check-runs?per_page=100.
 * @param {{ forkRepo?: string, sha: string, token: string, fetch: typeof fetch }} input
 * @returns {Promise<{ state: 'passed'|'failed'|'pending', runs: Array<{ name: string, status: string,
 *   conclusion: string|null }> }>}  'pending' while there is no run or any run is not 'completed'; 'failed' when a
 *   completed run's conclusion is not success, neutral or skipped (e.g. failure, cancelled, timed_out); else 'passed'.
 * @throws {TypeError} sha not 40 lower-case hex, or as checkGithubInput. @throws {Error} as githubRequest, and
 *   'github_malformed:check runs' for a body without a check_runs array.
 * @example await ciState({ sha, token, fetch })  // → { state: 'passed', runs: [{ name: 'check / lint-and-test', status: 'completed', conclusion: 'success' }] }
 */
export async function ciState(input) {
  const api = checkGithubInput(input);
  const { sha } = input;
  if (typeof sha !== 'string' || !SHA.test(sha)) throw new TypeError('sha must be 40 lower-case hex characters');
  const res = await githubRequest(api, 'GET', `/commits/${sha}/check-runs?per_page=100`);
  expectShape(res.ok && Array.isArray(res.body?.check_runs), 'check runs');
  const runs = res.body.check_runs.map((r) => ({
    name: String(r?.name ?? ''), status: String(r?.status ?? ''), conclusion: typeof r?.conclusion === 'string' ? r.conclusion : null,
  }));
  if (runs.length === 0 || runs.some((r) => r.status !== 'completed')) return { state: 'pending', runs };
  return { state: runs.every((r) => GOOD.has(r.conclusion)) ? 'passed' : 'failed', runs };
}

/**
 * DESTRUCTIVE (risk: medium): closes an agent's test PR that proves nothing (its issue got no still-broken or
 * already-fixed verdict), so the fork's PR list holds only evidence. Safe to rerun.
 * GET /pulls/<number>: merged → 'merged' (left as it is); already closed → 'closed'; else PATCH /pulls/<number>
 * { state: 'closed' } → 'closed'.
 * @param {{ number: number, token: string, fetch: typeof fetch, forkRepo?: string }} input
 * @returns {Promise<{ outcome: 'closed'|'merged', number: number, summary: string }>}  summary '<outcome> #<number>'.
 * @throws {TypeError} number not a positive integer, or as checkGithubInput. @throws {Error} as githubRequest;
 *   'github_malformed:pull' for a bad GET body, 'github_malformed:pull close' when the PATCH fails.
 * @example await closePr({ number: 15, token, fetch })  // → { outcome: 'closed', number: 15, summary: 'closed #15' }
 */
export async function closePr(input) {
  const api = checkGithubInput(input);
  const { number } = input;
  if (!Number.isInteger(number) || number <= 0) throw new TypeError('number must be a positive integer');
  const done = (outcome) => ({ outcome, number, summary: `${outcome} #${number}` });
  const pr = await githubRequest(api, 'GET', `/pulls/${number}`);
  expectShape(pr.ok && typeof pr.body?.state === 'string', 'pull');
  if (pr.body.merged === true || pr.body.merged_at) return done('merged');
  if (pr.body.state !== 'open') return done('closed');
  const closed = await githubRequest(api, 'PATCH', `/pulls/${number}`, { state: 'closed' });
  expectShape(closed.ok, 'pull close');
  return done('closed');
}

/**
 * DESTRUCTIVE (risk: medium): merges an agent's regression-test PR into the fork's dev, and only that kind: "Only
 * regression tests auto-merge, and only after the gate passes; fixes wait for a human." Safe to rerun.
 *
 * In order: the gate must be a sonar_gate result with outcome 'passed' whose analysedSha is headSha, else (also for
 * a missing, null or non-object gate) 'refused' 'gate_not_passed' (no request made). GET /pulls/<number>: already merged → 'merged'; not open, or its head
 * is no longer headSha → 'refused' ('pr_closed' / 'head_moved'). Then ciState(headSha) is polled every intervalMs
 * until it is not pending; 'failed' → 'refused' 'ci_failed'; still pending once now() - start >= timeoutMs →
 * 'refused' 'ci_timeout'. Then PUT /pulls/<number>/merge { sha: headSha, merge_method: 'squash' }: 200 with merged
 * true → 'merged'; any other answer (405 not mergeable, 409 head changed) → 'refused' 'merge_<status>'.
 *
 * @param {object} input
 * @param {number} input.number  The PR (positive integer).
 * @param {string} input.headSha  The commit the gate judged (40 hex).
 * @param {object} input.gate  sonarGate's result for that PR.
 * @param {string} input.token  @param {typeof fetch} input.fetch  @param {string} [input.forkRepo=FORK_REPO]
 * @param {() => number} [input.now=Date.now]  @param {(ms: number) => Promise<void>} [input.sleep]
 * @param {number} [input.timeoutMs=900000]  @param {number} [input.intervalMs=20000]  Positive integers.
 * @returns {Promise<{ outcome: 'merged'|'refused', reason: string|null, number: number, headSha: string,
 *   ci: Array<{ name: string, status: string, conclusion: string|null }>, summary: string }>}
 *   ci: the last check runs read ([] when CI was not read). summary: 'merged #<n>' or 'refused #<n> <reason>'.
 * @throws {TypeError} bad input. @throws {Error} as githubRequest; 'github_malformed:pull' for a bad PR body.
 * @example await mergeRegressionPr({ number: 14, headSha, gate: { outcome: 'passed', analysedSha: headSha }, token, fetch })
 *   // → { outcome: 'merged', reason: null, number: 14, headSha, ci: [...], summary: 'merged #14' }
 * @example await mergeRegressionPr({ number: 14, headSha, gate: { outcome: 'failed', analysedSha: headSha }, token, fetch })
 *   // → { outcome: 'refused', reason: 'gate_not_passed', ci: [], summary: 'refused #14 gate_not_passed', ... }
 */
export async function mergeRegressionPr(input) {
  const api = checkGithubInput(input);
  const { number, headSha, gate, now = Date.now, sleep = defaultSleep, timeoutMs = 900_000, intervalMs = 20_000 } = input;
  if (!Number.isInteger(number) || number <= 0) throw new TypeError('number must be a positive integer');
  if (typeof headSha !== 'string' || !SHA.test(headSha)) throw new TypeError('headSha must be 40 lower-case hex characters');
  if (typeof now !== 'function' || typeof sleep !== 'function') throw new TypeError('now and sleep must be functions');
  for (const [name, value] of [['timeoutMs', timeoutMs], ['intervalMs', intervalMs]]) {
    if (!Number.isInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`);
  }
  const done = (outcome, reason, ci = []) => ({
    outcome, reason, number, headSha, ci, summary: outcome === 'merged' ? `merged #${number}` : `refused #${number} ${reason}`,
  });
  if (gate?.outcome !== 'passed' || gate.analysedSha !== headSha) return done('refused', 'gate_not_passed');

  const pr = await githubRequest(api, 'GET', `/pulls/${number}`);
  expectShape(pr.ok && typeof pr.body?.state === 'string' && typeof pr.body.head?.sha === 'string', 'pull');
  if (pr.body.merged === true || pr.body.merged_at) return done('merged', null);
  if (pr.body.state !== 'open') return done('refused', 'pr_closed');
  if (pr.body.head.sha !== headSha) return done('refused', 'head_moved');

  const started = now();
  let ci = await ciState({ ...input, sha: headSha });
  while (ci.state === 'pending') {
    if (now() - started >= timeoutMs) return done('refused', 'ci_timeout', ci.runs);
    await sleep(intervalMs);
    ci = await ciState({ ...input, sha: headSha });
  }
  if (ci.state === 'failed') return done('refused', 'ci_failed', ci.runs);
  const merged = await githubRequest(api, 'PUT', `/pulls/${number}/merge`, { sha: headSha, merge_method: 'squash' });
  if (merged.ok && merged.body?.merged === true) return done('merged', null, ci.runs);
  return done('refused', `merge_${merged.status}`, ci.runs);
}
