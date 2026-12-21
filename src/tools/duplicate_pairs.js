/** The most older issues one newer issue is compared with. */
export const MAX_PAIRS_PER_ISSUE = 3;

const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const isStrings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

function checkItems(items, name) {
  const ok = (i) => i !== null && typeof i === 'object' && isPositiveInt(i.issue) && Array.isArray(i.links) && i.links.every(isPositiveInt)
    && isStrings(i.plugins) && isStrings(i.inputs) && typeof i.namesParseFormat === 'boolean';
  if (!Array.isArray(items) || !items.every(ok)) {
    throw new TypeError(`${name} must be an array of { issue, links, plugins, inputs, namesParseFormat }`);
  }
}

/** The plugins that say something about the bug: check_test makes a test load customParseFormat, so it counts only when the issue names it. */
function tellingPlugins(item) {
  return item.plugins.filter((p) => p !== 'customParseFormat' || item.namesParseFormat).sort((a, b) => a.localeCompare(b)).join(',');
}

/** The pair { newer, older, linked, shared }, or null when neither rule proposes it. */
function comparePair(n, o) {
  const linked = n.links.includes(o.issue) || o.links.includes(n.issue);
  const shared = [...new Set(n.inputs)].filter((v) => o.inputs.includes(v)).sort((a, b) => a.localeCompare(b));
  const sameUse = shared.length > 0 && tellingPlugins(n) === tellingPlugins(o);
  return linked || sameUse ? { newer: n.issue, older: o.issue, linked, shared } : null;
}

/**
 * Proposes which still-broken issues may be the same bug, for the Sceptic to judge. Pure: code proposes, the model judges.
 *
 * An older issue (lower number) is proposed for a newer one when either holds:
 *   - linked: one of the two names the other on GitHub (its number is in the other's links), in either direction;
 *   - the same plugins and at least one shared input: the proofs load the same dayjs plugins, leaving out
 *     customParseFormat for an issue that doesn't name it, and hold a common value.
 * At most maxPerIssue older issues per newer one: linked first, then more shared inputs, then the lower number.
 *
 * @param {object} input
 * @param {Array<{ issue: number, links: number[], plugins: string[], inputs: string[], namesParseFormat: boolean }>} input.newer
 *   The issues to find an original for. links: issue numbers linked on GitHub (its text, comments and cross-references);
 *   plugins and inputs: check_test.js's proofLiterals of its proof; namesParseFormat: the issue's text says
 *   customParseFormat.
 * @param {Array<object>} input.older  The possible originals, same shape. An issue may be in both lists.
 * @param {number} [input.maxPerIssue=MAX_PAIRS_PER_ISSUE]  Positive integer.
 * @returns {Array<{ newer: number, older: number, linked: boolean, shared: string[] }>}  Plain JSON, by newer ascending, then
 *   in the order above. shared: the common inputs, sorted ([] for a linked pair without one). No pair twice.
 * @throws {TypeError} for a malformed list or maxPerIssue.
 * @example duplicatePairs({
 *   newer: [{ issue: 1237, links: [], plugins: ['customParseFormat'], inputs: ['0000-01-01', '0001-01-01'], namesParseFormat: false }],
 *   older: [{ issue: 596, links: [1237], plugins: [], inputs: ['0001-01-01'], namesParseFormat: false }] })
 *   // → [{ newer: 1237, older: 596, linked: true, shared: ['0001-01-01'] }]
 */
export function duplicatePairs(input) {
  const { newer, older, maxPerIssue = MAX_PAIRS_PER_ISSUE } = input ?? {};
  checkItems(newer, 'newer');
  checkItems(older, 'older');
  if (!isPositiveInt(maxPerIssue)) throw new TypeError('maxPerIssue must be a positive integer');
  const unique = (items) => [...new Map(items.map((i) => [i.issue, i])).values()];
  const originals = unique(older);
  return unique(newer).sort((a, b) => a.issue - b.issue).flatMap((n) => originals.filter((o) => o.issue < n.issue)
    .map((o) => comparePair(n, o))
    .filter((pair) => pair !== null)
    .sort((a, b) => Number(b.linked) - Number(a.linked) || b.shared.length - a.shared.length || a.older - b.older)
    .slice(0, maxPerIssue));
}

/**
 * The first original behind an issue, following duplicate marks (#9 of #5, #5 of #2 → #2). Pure.
 * @param {number} issue
 * @param {Record<string, number>} duplicateOf  Issue number → the issue it is marked a duplicate of.
 * @returns {number} issue itself when it is marked as nobody's duplicate. A loop in the marks ends at its lowest number.
 * @throws {TypeError} when issue is not a positive integer or duplicateOf is not an object.
 * @example firstOriginal(9, { 9: 5, 5: 2 })  // → 2
 */
export function firstOriginal(issue, duplicateOf) {
  if (!isPositiveInt(issue)) throw new TypeError(`issue must be a positive integer, got ${issue}`);
  if (duplicateOf === null || typeof duplicateOf !== 'object') throw new TypeError('duplicateOf must be an object');
  const seen = [issue];
  for (;;) {
    const next = duplicateOf[seen.at(-1)];
    if (!isPositiveInt(next)) return seen.at(-1);
    const at = seen.indexOf(next);
    if (at !== -1) return Math.min(...seen.slice(at));
    seen.push(next);
  }
}
