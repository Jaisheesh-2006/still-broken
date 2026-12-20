/** The most issue-named zones a proof runs in, besides the base zone (PLAN.md Phase 3, fix 1). */
export const MAX_ISSUE_ZONES = 3;

/**
 * Anything shaped like an IANA name: `Area/Location` or `Area/Location/Sub`. Checked against the zone list after. A
 * match never starts in the middle of a letter run (the lookbehind), so a long run without a '/' is scanned once,
 * not once per letter (SonarQube S8786: the text is untrusted issue text).
 */
const ZONE_LIKE = /(?<![A-Za-z_])[A-Za-z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+){1,2}/g;

function supportedZones() {
  return Intl.supportedValuesOf('timeZone');
}

/**
 * Lists the IANA time zones an issue writes by name, so the harness can run the proof in them too. Pure apart from
 * the default zone list.
 *
 * A zone counts only when it is written out as an IANA name (for example `America/New_York` inside
 * `dayjs.tz('...', 'America/New_York')`) and is in `supported` (compared ignoring case; the result uses the list's
 * spelling). A zone described in words ("I'm in London", "BST", "EST", "UTC+5") is not found. Names in the result are
 * distinct, in the order they first appear, without `exclude`, and at most `max` of them.
 *
 * @param {object} input
 * @param {string} input.text  The issue's title and body. Untrusted; only read.
 * @param {string[]} [input.supported=Intl.supportedValuesOf('timeZone')]  The zone names allowed.
 * @param {string} [input.exclude]  A zone to leave out (the base zone the harness runs last, e.g. 'UTC'); compared
 *   ignoring case.
 * @param {number} [input.max=MAX_ISSUE_ZONES]  Positive integer.
 * @returns {string[]}
 * @throws {TypeError} when text is not a string, supported is not an array of strings, exclude is given and is not a
 *   string, or max is not a positive integer.
 * @example issueZones({ text: "dayjs(d).tz('America/New_York').daysInMonth() // returns 1" })  // → ['America/New_York']
 * @example issueZones({ text: 'asia/tokyo then Europe/London then Asia/Tokyo' })  // → ['Asia/Tokyo', 'Europe/London']
 * @example issueZones({ text: "require('dayjs/plugin/utc'); I'm in London (BST)" })  // → []
 * @example issueZones({ text: 'Europe/London', exclude: 'europe/london' })  // → []
 */
export function issueZones(input) {
  const { text, supported = supportedZones(), exclude, max = MAX_ISSUE_ZONES } = input ?? {};
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  if (!Array.isArray(supported) || !supported.every((z) => typeof z === 'string')) {
    throw new TypeError('supported must be an array of strings');
  }
  if (exclude !== undefined && typeof exclude !== 'string') throw new TypeError('exclude must be a string');
  if (!Number.isInteger(max) || max <= 0) throw new TypeError('max must be a positive integer');
  const byLower = new Map(supported.map((zone) => [zone.toLowerCase(), zone]));
  const skip = exclude?.toLowerCase();
  const found = [];
  for (const match of text.matchAll(ZONE_LIKE)) {
    const zone = byLower.get(match[0].toLowerCase());
    if (!zone || zone.toLowerCase() === skip || found.includes(zone)) continue;
    found.push(zone);
    if (found.length === max) break;
  }
  return found;
}

/**
 * The zones one proof runs in, in run order: the issue's zones first (issueZones with exclude = base: where the
 * reporter saw the bug), then the base zone last (PLAN.md Phase 3 fix 1). Pure apart from the default zone list.
 * @param {{ base: string, text: string, supported?: string[] }} input  base: non-empty, e.g. 'UTC'.
 * @returns {string[]} [...issueZones({ text, supported, exclude: base }), base], 1 to 4 names; the base is always last.
 * @throws {TypeError} when base is not a non-empty string, or as issueZones.
 * @example runZones({ base: 'UTC', text: "tz('America/New_York')" })  // → ['America/New_York', 'UTC']
 * @example runZones({ base: 'UTC', text: 'Asia/Tokyo and Europe/London' })  // → ['Asia/Tokyo', 'Europe/London', 'UTC']
 * @example runZones({ base: 'UTC', text: 'no zone here' })  // → ['UTC']
 */
export function runZones(input) {
  const { base, text, supported } = input ?? {};
  if (typeof base !== 'string' || base === '') throw new TypeError('base must be a non-empty string');
  return [...issueZones({ text, exclude: base, ...(supported === undefined ? {} : { supported }) }), base];
}
