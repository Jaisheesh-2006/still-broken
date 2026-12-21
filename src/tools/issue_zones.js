/** The most issue-named zones a proof runs in, besides the base zone (PLAN.md Phase 3, fix 1). */
export const MAX_ISSUE_ZONES = 3;

/**
 * Anything shaped like an IANA name: `Area/Location` or `Area/Location/Sub`. Checked against the zone list after. A
 * match never starts in the middle of a letter run (the lookbehind), so a long run without a '/' is scanned once,
 * not once per letter (SonarQube S8786: the text is untrusted issue text).
 */
const ZONE_LIKE = /(?<![A-Za-z_])[A-Za-z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+){1,2}/g;

/**
 * A whole-hour offset right after UTC or GMT: 'UTC +3', 'UTC+3', 'GMT-03:00', 'GMT+0300'. Every part has a fixed length,
 * so it can't backtrack (S8786). The lookahead drops other minutes ('+05:30', '+5.5'), the lookbehind drops the zone name
 * 'Etc/GMT+3', whose sign means the opposite.
 */
const UTC_OFFSET = /(?<![A-Za-z0-9_]|Etc\/)(?:UTC|GMT) ?([+-]\d{1,2})(?::?00)?(?!\d|[:.]\d)/gi;

/** The fixed zone of a whole-hour offset ('+3' → 'Etc/GMT-3': these names flip the sign), or null when there is none. */
function offsetZone(offset) {
  const hours = Number(offset);
  if (hours === 0 || hours < -12 || hours > 14) return null;
  return `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`;
}

function supportedZones() {
  return Intl.supportedValuesOf('timeZone');
}

/**
 * Lists the time zones an issue writes, so the harness can run the proof in them too. Pure apart from the default zone
 * list. Two forms count:
 *   1. an IANA name written out (for example `America/New_York` inside `dayjs.tz('...', 'America/New_York')`) that is in
 *      `supported` (compared ignoring case; the result uses the list's spelling);
 *   2. a whole-hour offset right after UTC or GMT (any case): at most one space, '+' or '-', 1 or 2 digits, then
 *      optionally ':00' or '00'. It becomes the fixed zone Etc/GMT with the sign flipped, as those names count hours west:
 *      'UTC +3', 'UTC+3', 'GMT+03:00' and 'GMT+0300' → 'Etc/GMT-3'; 'GMT-03:00' → 'Etc/GMT+3'. `supported` is not used
 *      for these (Intl accepts them but does not list them). Not found: offset 0, one outside -12..+14, one with other
 *      minutes ('UTC+5:30', 'GMT+0530', 'UTC+5.5'), an offset with no UTC or GMT right before it (the '+00:00' of
 *      '2023-03-23T10:23:09+00:00'), UTC or GMT inside a longer word, and the zone name 'Etc/GMT+3' itself.
 * A zone described in words ("I'm in London", "BST", "EST") is not found.
 * The result is distinct, without `exclude`, at most `max` long: every zone of form 1 in the order it first appears, then
 * those of form 2 in the order they first appear. So names win when there is no room for all.
 *
 * @param {object} input
 * @param {string} input.text  The issue's title and body. Untrusted; only read.
 * @param {string[]} [input.supported=Intl.supportedValuesOf('timeZone')]  The zone names allowed (form 1).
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
 * @example issueZones({ text: "Time zone: UTC +3. tz('Europe/Dublin') gives 2023-03-23T10:23:09+00:00" })  // → ['Europe/Dublin', 'Etc/GMT-3']  (#2266)
 * @example issueZones({ text: 'Time zone: GMT-03:00, but should use UTC' })  // → ['Etc/GMT+3']  (#2564)
 * @example issueZones({ text: 'UTC+00:00, UTC+5:30, GMT+0530, UTC+15' })  // → []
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
  const named = [...text.matchAll(ZONE_LIKE)].map((match) => byLower.get(match[0].toLowerCase()));
  const offsets = [...text.matchAll(UTC_OFFSET)].map((match) => offsetZone(match[1]));
  const found = [...named, ...offsets].filter((zone) => zone && zone.toLowerCase() !== skip);
  return [...new Set(found)].slice(0, max);
}

/**
 * The zones one proof runs in, in run order: the issue's zones first (issueZones with exclude = base: where the
 * reporter saw the bug), then the base zone last (PLAN.md Phase 3 fix 1). Pure apart from the default zone list.
 * @param {{ base: string, text: string, supported?: string[] }} input  base: non-empty, e.g. 'UTC'.
 * @returns {string[]} [...issueZones({ text, supported, exclude: base }), base], 1 to 4 names; the base is always last.
 * @throws {TypeError} when base is not a non-empty string, or as issueZones.
 * @example runZones({ base: 'UTC', text: "tz('America/New_York')" })  // → ['America/New_York', 'UTC']
 * @example runZones({ base: 'UTC', text: 'Asia/Tokyo and Europe/London' })  // → ['Asia/Tokyo', 'Europe/London', 'UTC']
 * @example runZones({ base: 'UTC', text: 'Europe/Dublin, Time zone: UTC +3' })  // → ['Europe/Dublin', 'Etc/GMT-3', 'UTC']
 * @example runZones({ base: 'UTC', text: 'no zone here' })  // → ['UTC']
 */
export function runZones(input) {
  const { base, text, supported } = input ?? {};
  if (typeof base !== 'string' || base === '') throw new TypeError('base must be a non-empty string');
  return [...issueZones({ text, exclude: base, ...(supported === undefined ? {} : { supported }) }), base];
}
