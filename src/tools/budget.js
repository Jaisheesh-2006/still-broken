const REQUESTS_TAG = /\[requests (\d+)\]/;

/**
 * The tag a Tirion step appends to its summary, so the night log carries the model requests and a restarted night can
 * count them again. Pure.
 * @param {number|null|undefined} requests
 * @returns {string} ' [requests <n>]' for a non-negative integer, else ''.
 * @example requestsTag(3)  // → ' [requests 3]'
 * @example requestsTag(null)  // → ''
 */
export function requestsTag(requests) {
  return Number.isInteger(requests) && requests >= 0 ? ` [requests ${requests}]` : '';
}

/**
 * The model requests one log line or step result records (the first '[requests <n>]' in it). Pure.
 * @param {string} text
 * @returns {number} n, or 0 when there is no tag.
 * @example requestsIn('2026-12-21T01:00:00Z  #929  reproducer  written attempt 1 [requests 7]  $0.2100')  // → 7
 */
export function requestsIn(text) {
  const match = REQUESTS_TAG.exec(String(text ?? ''));
  return match ? Number(match[1]) : 0;
}

/**
 * Sums requestsIn over every line of a night log. Pure.
 * @param {string} text  The log's text ('' when it doesn't exist).
 * @returns {number}
 * @example requestsFromLog('a [requests 2]  $0.1\nb  $0\nc [requests 5]  $0.2\n')  // → 7
 */
export function requestsFromLog(text) {
  return String(text ?? '').split(/\r?\n/).reduce((sum, line) => sum + requestsIn(line), 0);
}

/**
 * Whether the night must stop for its budget, and why, in words the log keeps. Pure. Cost is checked first.
 * @param {object} input
 * @param {number} input.spentUsd  Finite, >= 0.
 * @param {number} input.limitUsd  Finite, > 0 (NIGHT_BUDGET_USD).
 * @param {number} [input.requests=0]  Integer >= 0: model requests so far.
 * @param {number|null} [input.maxRequests=null]  Positive integer (NIGHT_MAX_REQUESTS), or null for no request limit.
 * @returns {{ stop: boolean, reason: 'cost'|'requests'|null, summary: string }}
 *   stop when spentUsd >= limitUsd ('cost') or, with a limit, requests >= maxRequests ('requests'). summary:
 *   'cost $<spent 4 dp> reached the budget $<limit 4 dp>', 'requests <n> reached the limit <max>', or
 *   'within budget: $<spent> of $<limit>, <n> requests' + (' of <max>' with a limit).
 * @throws {TypeError} for any input outside the ranges above.
 * @example budgetStop({ spentUsd: 5.01, limitUsd: 5, requests: 10 })  // → { stop: true, reason: 'cost', summary: 'cost $5.0100 reached the budget $5.0000' }
 * @example budgetStop({ spentUsd: 1, limitUsd: 5, requests: 400, maxRequests: 400 })  // → { stop: true, reason: 'requests', summary: 'requests 400 reached the limit 400' }
 * @example budgetStop({ spentUsd: 1, limitUsd: 5, requests: 3 })  // → { stop: false, reason: null, summary: 'within budget: $1.0000 of $5.0000, 3 requests' }
 */
export function budgetStop(input) {
  const { spentUsd, limitUsd, requests = 0, maxRequests = null } = input ?? {};
  if (typeof spentUsd !== 'number' || !Number.isFinite(spentUsd) || spentUsd < 0) throw new TypeError('spentUsd must be a finite number >= 0');
  if (typeof limitUsd !== 'number' || !Number.isFinite(limitUsd) || limitUsd <= 0) throw new TypeError('limitUsd must be a finite number > 0');
  if (!Number.isInteger(requests) || requests < 0) throw new TypeError('requests must be an integer >= 0');
  if (maxRequests !== null && (!Number.isInteger(maxRequests) || maxRequests <= 0)) throw new TypeError('maxRequests must be a positive integer or null');
  const money = (n) => `$${n.toFixed(4)}`;
  if (spentUsd >= limitUsd) return { stop: true, reason: 'cost', summary: `cost ${money(spentUsd)} reached the budget ${money(limitUsd)}` };
  if (maxRequests !== null && requests >= maxRequests) {
    return { stop: true, reason: 'requests', summary: `requests ${requests} reached the limit ${maxRequests}` };
  }
  const of = maxRequests === null ? '' : ` of ${maxRequests}`;
  return { stop: false, reason: null, summary: `within budget: ${money(spentUsd)} of ${money(limitUsd)}, ${requests} requests${of}` };
}
