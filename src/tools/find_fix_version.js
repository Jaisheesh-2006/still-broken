import { compareVersions, isVersion, sortVersions } from './versions.js';

/** Outcomes a probe may report (a frozen array). */
export const PROBE_OUTCOMES = Object.freeze(['passed', 'failed_assertion', 'crashed', 'install_failed']);

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};
const isOutcome = (v) => PROBE_OUTCOMES.includes(v);

function checkInput(input) {
  const { versions, reported, latest, probe, saved = {}, onProbe } = input ?? {};
  if (!Array.isArray(versions)) throw new TypeError('versions must be an array');
  if (!isVersion(reported)) throw new TypeError(`reported must be x.y.z, got ${reported}`);
  if (!isVersion(latest)) throw new TypeError(`latest must be x.y.z, got ${latest}`);
  if (compareVersions(reported, latest) >= 0) throw new TypeError(`reported ${reported} must be lower than latest ${latest}`);
  if (typeof probe !== 'function') throw new TypeError('probe must be a function');
  if (onProbe !== undefined && typeof onProbe !== 'function') throw new TypeError('onProbe must be a function');
  const known = saved ?? {};
  if (!isPlainObject(known)) throw new TypeError('saved must be a plain object or null');
  for (const [version, outcome] of Object.entries(known)) {
    if (!isVersion(version)) throw new TypeError(`saved key is not a version: ${version}`);
    if (!isOutcome(outcome)) throw new TypeError(`saved[${version}] must be one of ${PROBE_OUTCOMES.join(', ')}`);
  }
  return { versions, reported, latest, probe, saved: known, onProbe };
}

/** True when some passing version is lower than some failing one, within [reported, latest]. */
function contradicts(results, reported, latest) {
  let highestFailed = reported;
  let lowestPassed = latest;
  for (const [version, outcome] of Object.entries(results)) {
    if (compareVersions(version, reported) < 0 || compareVersions(version, latest) > 0) continue;
    if (outcome === 'failed_assertion' && compareVersions(version, highestFailed) > 0) highestFailed = version;
    if (outcome === 'passed' && compareVersions(version, lowestPassed) < 0) lowestPassed = version;
  }
  return compareVersions(highestFailed, lowestPassed) > 0;
}

/**
 * Finds the first published version where the reproducing test passes, by binary search between a known-bad
 * `reported` version and a known-good `latest` version. Neither endpoint is ever probed.
 *
 * Candidates: sortVersions(versions) (so prereleases, build tags and non-versions are ignored, duplicates removed)
 * restricted to versions strictly greater than `reported` and strictly lower than `latest`, followed by `latest`
 * itself as the known-good end. The search keeps a bracket (lastBad, firstGood), starting at (reported, latest),
 * and repeatedly looks at the middle candidate between them: index floor((iBad + iGood) / 2) of the candidate list,
 * where iBad = -1 stands for `reported`. For that version the outcome is `saved[version]` when present (no probe,
 * no onProbe call), otherwise `await probe(version)`, followed by `await onProbe(version, outcome)`. Then:
 *   - 'passed'           → firstGood = that version
 *   - 'failed_assertion' → lastBad = that version
 *   - 'crashed' or 'install_failed' → the search STOPS at once with that outcome (no neighbour is tried). The
 *     bracket is left as it was, so the caller can still give a version-level answer ("fixed after lastBad, by
 *     firstGood"). A saved 'crashed'/'install_failed' stops a rerun the same way; drop it from `saved` to retry.
 * It ends when lastBad and firstGood are neighbours in the candidate list (outcome 'found', fixVersion = firstGood).
 *
 * Monotonic check, done once the search ends (whatever stopped it), over every known result: `saved` entries plus
 * this run's probes, ignoring versions outside [reported, latest], with `reported` counted as failing and `latest`
 * as passing. If any 'passed' version is lower than any 'failed_assertion' version, the outcome is 'not_monotonic'
 * (it takes precedence over 'crashed'/'install_failed'). Only saved results can produce this, since the search's
 * own probes always keep the bracket ordered; e.g. saved { [reported]: 'passed' } or a saved failure above a pass.
 *
 * @param {object} input
 * @param {unknown[]} input.versions  Published npm versions in any order (e.g. npmVersions().versions).
 * @param {string} input.reported     x.y.z where the test fails (known bad). Need not be in `versions`.
 * @param {string} input.latest       x.y.z where the test passes (known good). Need not be in `versions`.
 * @param {(version: string) => Promise<{ outcome: string }>} input.probe  Installs `version` and runs the test;
 *   resolves to an object whose `outcome` is one of PROBE_OUTCOMES. A rejection propagates unchanged.
 * @param {Record<string, string>|null} [input.saved={}]  version → outcome of probes already done (a checkpoint).
 *   Not modified.
 * @param {(version: string, outcome: string) => (void|Promise<void>)} [input.onProbe]  Awaited after every new probe,
 *   before the next one, so the caller can checkpoint. A rejection propagates.
 * @returns {Promise<{ outcome: 'found'|'not_monotonic'|'crashed'|'install_failed', fixVersion: string|null,
 *   lastBad: string, firstGood: string, probes: Array<{ version: string, outcome: string, saved: boolean }> }>}
 *   Plain JSON. fixVersion = firstGood when outcome is 'found', else null. lastBad/firstGood = the bracket when the
 *   search ended (reported ≤ lastBad < firstGood ≤ latest). probes = every version the search looked at, in order,
 *   including ones answered from `saved` (saved: true); for 'crashed'/'install_failed' the last probe is the one that
 *   stopped it. A rerun with saved = all earlier probes returns the same result without calling probe.
 * @throws {TypeError} (rejects before any probe) when versions is not an array; reported or latest is not x.y.z;
 *   reported is not lower than latest; probe is not a function; onProbe is given and not a function; saved is not a
 *   plain object (or null); a saved key is not x.y.z or a saved value is not one of PROBE_OUTCOMES.
 * @throws {Error} when probe resolves to something without a valid `outcome` (a bug in the probe).
 * @example await findFixVersion({ versions: ['1.8.0', '1.8.1', '1.8.2', '1.8.3'], reported: '1.8.0', latest: '1.8.3',
 *   probe: async (v) => ({ outcome: v === '1.8.1' ? 'failed_assertion' : 'passed' }) })
 *   // candidates [1.8.1, 1.8.2, 1.8.3]: probes 1.8.1 (failed_assertion), then 1.8.2 (passed)
 *   // → { outcome: 'found', fixVersion: '1.8.2', lastBad: '1.8.1', firstGood: '1.8.2',
 *   //     probes: [{ version: '1.8.1', outcome: 'failed_assertion', saved: false }, { version: '1.8.2', outcome: 'passed', saved: false }] }
 * @example await findFixVersion({ versions: ['1.0.0', '1.0.1'], reported: '1.0.0', latest: '1.0.1', probe })
 *   // → { outcome: 'found', fixVersion: '1.0.1', lastBad: '1.0.0', firstGood: '1.0.1', probes: [] }  (probe never called)
 * @example await findFixVersion({ versions: ['1.0.0', '1.0.1', '1.0.2'], reported: '1.0.0', latest: '1.0.2',
 *   probe: async () => ({ outcome: 'install_failed' }) })
 *   // → { outcome: 'install_failed', fixVersion: null, lastBad: '1.0.0', firstGood: '1.0.2',
 *   //     probes: [{ version: '1.0.1', outcome: 'install_failed', saved: false }] }
 */
export async function findFixVersion(input) {
  const { versions, reported, latest, probe, saved, onProbe } = checkInput(input);
  const candidates = sortVersions(versions).filter(
    (v) => compareVersions(v, reported) > 0 && compareVersions(v, latest) < 0,
  );
  candidates.push(latest);
  const results = { ...saved };
  const probes = [];
  let bad = -1;
  let good = candidates.length - 1;
  let stopped = null;
  while (good - bad > 1) {
    const mid = Math.floor((bad + good) / 2);
    const version = candidates[mid];
    let outcome;
    const fromSaved = Object.hasOwn(saved, version);
    if (fromSaved) {
      outcome = saved[version];
    } else {
      const result = await probe(version);
      outcome = result?.outcome;
      if (!isOutcome(outcome)) throw new Error(`probe(${version}) returned no valid outcome: ${JSON.stringify(result)}`);
      results[version] = outcome;
      if (onProbe) await onProbe(version, outcome);
    }
    probes.push({ version, outcome, saved: fromSaved });
    if (outcome === 'passed') good = mid;
    else if (outcome === 'failed_assertion') bad = mid;
    else {
      stopped = outcome;
      break;
    }
  }
  const lastBad = bad === -1 ? reported : candidates[bad];
  const firstGood = candidates[good];
  let outcome = stopped ?? 'found';
  if (contradicts(results, reported, latest)) outcome = 'not_monotonic';
  return { outcome, fixVersion: outcome === 'found' ? firstGood : null, lastBad, firstGood, probes };
}
