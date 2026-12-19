import { isVersion } from './versions.js';

/** The five verdict values decideVerdict can return (a frozen array). */
export const DECISIONS = Object.freeze(['still_broken', 'already_fixed', 'duplicate', 'could_not_reproduce', 'retry']);

const OUTCOMES = new Set(['passed', 'failed_assertion', 'crashed']);

function checkRun(name, run) {
  if (run === null) return;
  if (run === undefined || typeof run !== 'object' || !OUTCOMES.has(run.outcome)) {
    throw new TypeError(`${name} must be null or a run with outcome passed, failed_assertion or crashed`);
  }
}

/** Returns the reason that leaves the verdict unsettled, or a settled [verdict, reason] pair. */
function rule({ reported, latest, fixVersion, duplicateOf, vetoed }) {
  if (duplicateOf !== null) return ['duplicate', 'duplicate'];
  if (vetoed) return [null, 'sceptic_veto'];
  if (latest === null) return [null, 'latest_not_run'];
  if (latest.outcome === 'crashed') return [null, 'crashed_latest'];
  if (latest.outcome === 'failed_assertion' && reported?.outcome === 'passed') return [null, 'passes_on_reported'];
  if (latest.outcome === 'failed_assertion') return ['still_broken', 'fails_today'];
  if (reported === null) return [null, 'reported_not_run'];
  if (reported.outcome === 'crashed') return [null, 'crashed_reported'];
  if (reported.outcome === 'passed') return [null, 'passes_on_both'];
  if (fixVersion !== null) return ['already_fixed', 'fixed_by_version'];
  return [null, 'no_fix_version'];
}

/**
 * Applies the project's verdict rules to the runs of one reproducing test. Pure.
 *
 * @param {object} input
 * @param {{ outcome: 'passed'|'failed_assertion'|'crashed' }|null} input.reported  Run on the version the issue reported
 *   (other fields of the object are ignored), or null when it wasn't run.
 * @param {{ outcome: 'passed'|'failed_assertion'|'crashed' }|null} input.latest    Run on today's latest version, or null.
 * @param {string|null} [input.fixVersion=null]   First version where the test passes, when one was found ('x.y.z').
 * @param {number|null} [input.duplicateOf=null]  Issue number this one duplicates, when grouping found one.
 * @param {boolean} [input.vetoed=false]          The Sceptic vetoed the test.
 * @param {number} [input.attempt=1]              Which attempt this is, 1-based.
 * @param {number} [input.maxAttempts=2]
 * @returns {{ verdict: 'still_broken'|'already_fixed'|'duplicate'|'could_not_reproduce'|'retry', reason: string, final: boolean }}
 *
 * Rules, first match wins:
 *   1. duplicateOf is set                                   → 'duplicate',     reason 'duplicate'
 *   2. vetoed                                               → UNSETTLED,       reason 'sceptic_veto'
 *   3. latest is null                                       → UNSETTLED,       reason 'latest_not_run'
 *   4. latest crashed                                       → UNSETTLED,       reason 'crashed_latest'
 *   5. latest failed_assertion and reported passed          → UNSETTLED,       reason 'passes_on_reported'
 *      (a test that asserts the buggy output: it passes on the reported version and fails once dayjs is fixed)
 *   6. latest failed_assertion                              → 'still_broken',  reason 'fails_today'
 *      (reported failed_assertion, crashed or null)
 *   7. latest passed and reported is null                   → UNSETTLED,       reason 'reported_not_run'
 *   8. latest passed and reported crashed                   → UNSETTLED,       reason 'crashed_reported'
 *   9. latest passed and reported passed                    → UNSETTLED,       reason 'passes_on_both'
 *  10. latest passed, reported failed_assertion, fixVersion → 'already_fixed', reason 'fixed_by_version'
 *  11. latest passed, reported failed_assertion, no fixVersion → UNSETTLED,    reason 'no_fix_version'
 * UNSETTLED means verdict 'retry' with final false when attempt < maxAttempts, otherwise 'could_not_reproduce' with
 * final true (same reason). Every other verdict has final true.
 *
 * @throws {TypeError} when attempt or maxAttempts is not a positive integer, attempt > maxAttempts, a non-null run has
 *   an outcome other than the three above (or is not an object), fixVersion is neither null nor an 'x.y.z' string,
 *   duplicateOf is neither null nor a positive integer, or vetoed is not a boolean.
 *
 * @example decideVerdict({ reported: { outcome: 'failed_assertion' }, latest: { outcome: 'failed_assertion' } })
 *   // → { verdict: 'still_broken', reason: 'fails_today', final: true }
 * @example decideVerdict({ reported: { outcome: 'failed_assertion' }, latest: { outcome: 'passed' }, fixVersion: '1.10.5' })
 *   // → { verdict: 'already_fixed', reason: 'fixed_by_version', final: true }
 * @example decideVerdict({ reported: { outcome: 'passed' }, latest: { outcome: 'failed_assertion' } })
 *   // → { verdict: 'retry', reason: 'passes_on_reported', final: false }   (attempt 2 of 2 → 'could_not_reproduce')
 * @example decideVerdict({ reported: { outcome: 'crashed' }, latest: { outcome: 'failed_assertion' } })
 *   // → { verdict: 'still_broken', reason: 'fails_today', final: true }
 * @example decideVerdict({ reported: { outcome: 'passed' }, latest: { outcome: 'crashed' } })
 *   // → { verdict: 'retry', reason: 'crashed_latest', final: false }
 * @example decideVerdict({ reported: { outcome: 'passed' }, latest: { outcome: 'passed' }, attempt: 2 })
 *   // → { verdict: 'could_not_reproduce', reason: 'passes_on_both', final: true }
 */
export function decideVerdict(input) {
  const {
    reported, latest, fixVersion = null, duplicateOf = null, vetoed = false, attempt = 1, maxAttempts = 2,
  } = input ?? {};
  if (!Number.isInteger(attempt) || attempt < 1) throw new TypeError('attempt must be a positive integer');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new TypeError('maxAttempts must be a positive integer');
  if (attempt > maxAttempts) throw new TypeError('attempt must not exceed maxAttempts');
  checkRun('reported', reported);
  checkRun('latest', latest);
  if (fixVersion !== null && !isVersion(fixVersion)) throw new TypeError('fixVersion must be null or an x.y.z version');
  if (duplicateOf !== null && !(Number.isInteger(duplicateOf) && duplicateOf > 0)) {
    throw new TypeError('duplicateOf must be null or a positive integer');
  }
  if (typeof vetoed !== 'boolean') throw new TypeError('vetoed must be a boolean');

  const [verdict, reason] = rule({ reported, latest, fixVersion, duplicateOf, vetoed });
  if (verdict !== null) return { verdict, reason, final: true };
  if (attempt < maxAttempts) return { verdict: 'retry', reason, final: false };
  return { verdict: 'could_not_reproduce', reason, final: true };
}
