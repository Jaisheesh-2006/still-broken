const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * @param {unknown} value
 * @returns {boolean} true only for a string 'MAJOR.MINOR.PATCH' of plain decimal numbers with no leading zeros
 *   (0 itself is fine): '1.8.28', '0.0.1', '10.0.0' → true. 'v1.8.28', '1.8', '1.8.28-beta.1', '1.8.28+b',
 *   ' 1.8.28', '01.2.3', '--foo', 'latest', 1.8, null → false.
 */
export function isVersion(value) {
  return typeof value === 'string' && VERSION.test(value);
}

/**
 * Numeric comparison, part by part. compareVersions('1.10.0', '1.9.9') → 1; ('1.8.28', '1.8.28') → 0; ('1.8.2', '1.8.10') → -1.
 * @returns {-1|0|1}
 * @throws {TypeError} if either argument is not isVersion.
 */
export function compareVersions(a, b) {
  if (!isVersion(a) || !isVersion(b)) throw new TypeError(`not a version: ${isVersion(a) ? b : a}`);
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

/**
 * @param {unknown[]} list
 * @returns {string[]} a new array: entries that are isVersion, duplicates removed, ascending by compareVersions.
 *   The input is not modified. sortVersions(['1.10.0', 'x', '1.9.0', '1.9.0']) → ['1.9.0', '1.10.0'].
 */
export function sortVersions(list) {
  return [...new Set(list.filter(isVersion))].sort(compareVersions);
}

/**
 * The version that was current at a date: the HIGHEST version (by compareVersions) in `versions` whose publish
 * time `time[v]` (ISO string) is at or before `date`. Versions with no entry in `time` are ignored.
 * @param {{ versions: string[], time: Record<string, string> }} npm
 * @param {string|number} date  ISO string or epoch ms.
 * @returns {string|null} null when no version was published by then.
 * @example versionAt({ versions: ['1.8.27', '1.8.28', '1.9.0'], time: { '1.8.27': '2020-05-01T00:00:00Z', '1.8.28': '2020-06-01T00:00:00Z', '1.9.0': '2020-07-01T00:00:00Z' } }, '2020-06-11T00:00:00Z')
 *   // → '1.8.28'   (and '2020-06-01T00:00:00Z' exactly → '1.8.28'; '2020-01-01' → null)
 */
export function versionAt(npm, date) {
  const limit = new Date(date).getTime();
  let best = null;
  for (const version of sortVersions(npm.versions)) {
    const published = npm.time[version];
    if (typeof published !== 'string') continue;
    if (new Date(published).getTime() <= limit) best = version;
  }
  return best;
}
