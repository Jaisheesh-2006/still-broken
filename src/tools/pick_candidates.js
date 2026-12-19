import { versionAt } from './versions.js';

const FEATURE_LABEL = /feature|enhancement/i;
const FEATURE_TITLE = /^\s*[[(]?(?:feat|feature)\b/i;
const EXPECTATION = /expect|should|instead|actual|correct|wrong|\bbut\s+(?:it\s+)?(?:got|gets|return|returns|give|gives|show|shows|output|outputs)\b/i;
const VERSION_IN_TEXT = /(?<![\d.])(\d+\.\d+\.\d+)(?![\d]|\.\d)/g;

function isFeatureRequest(issue) {
  if (issue.labels.some((label) => FEATURE_LABEL.test(label))) return true;
  return /feature request/i.test(issue.title) || FEATURE_TITLE.test(issue.title);
}

function hasCodeSample(body) {
  return body.includes('```') || body.split(/\r?\n/).some((line) => line.includes('dayjs(') || line.includes('dayjs.'));
}

function hasOpenFixPr(prs = []) {
  return prs.some((pr) => pr.closesIssue === true && pr.merged === false && pr.state === 'open');
}

function versionFromText(text, known) {
  for (const match of text.matchAll(VERSION_IN_TEXT)) {
    if (known.has(match[1])) return match[1];
  }
  return null;
}

/**
 * Keeps the bug reports worth rechecking and finds the version each was reported against. Pure.
 * @param {object} input
 * @param {Array<{ number: number, title: string, body: string, createdAt: string, labels: string[] }>} input.issues
 *   As returned by fetch_issues.
 * @param {Record<number, Array<{ number: number, state: string, merged: boolean, closesIssue: boolean }>>} [input.timelines={}]
 *   Linked PRs per issue number (fetchTimeline's linkedPrs). A missing entry means no linked PRs.
 * @param {{ versions: string[], time: Record<string, string> }} input.npm  Published dayjs versions and their publish times.
 * @returns {{ candidates: Array<{ number: number, title: string, reportedVersion: string, versionSource: 'issue_text'|'release_at_creation' }>,
 *   dropped: Array<{ number: number, reason: string }> }}
 *   Every issue lands in exactly one of the two lists; both keep the input order.
 *
 * Rules, in this order; the first that applies drops the issue with that reason:
 *   1. 'feature_request': a label containing 'feature' or 'enhancement', or a title containing 'feature request' or
 *      starting (after optional whitespace and '[' or '(') with the word 'feat' or 'feature'. Case-insensitive.
 *   2. 'no_code_sample': the body has no ``` fenced block AND no line containing 'dayjs(' or 'dayjs.'.
 *   3. 'no_expected_result': title + body contain none of 'expect', 'should', 'instead', 'actual', 'correct', 'wrong',
 *      or 'but' + optional 'it ' + got|gets|return|returns|give|gives|show|shows|output|outputs (case-insensitive).
 *   4. 'linked_fix_pr': a linked PR with closesIssue true, merged false and state 'open'.
 *   5. Reported version: 'issue_text' = the first 'x.y.z' in title + '\n' + body that is in npm.versions and not part of
 *      a longer dotted or digit run; otherwise 'release_at_creation' = the highest version published at or before
 *      createdAt; otherwise dropped with 'no_known_version'.
 *
 * @throws {TypeError} when issues is not an array or npm lacks a versions array or a time object.
 *
 * @example pickCandidates({ issues: [{ number: 929, title: 'customParseFormat strict mode bug', createdAt: '2020-06-11T00:00:00Z',
 *   labels: [], state: 'open', url: 'u', body: 'dayjs 1.8.28\n```js\ndayjs("2018-04-01 00:01:00 +0000", "YYYY-MM-DD HH:mm:ss ZZ", true)\n```\nexpected a valid date' }],
 *   npm: { versions: ['1.8.27', '1.8.28'], time: { '1.8.27': '2020-05-01T00:00:00Z', '1.8.28': '2020-06-01T00:00:00Z' } } })
 *   // → { candidates: [{ number: 929, title: 'customParseFormat strict mode bug', reportedVersion: '1.8.28', versionSource: 'issue_text' }], dropped: [] }
 */
export function pickCandidates(input) {
  const { issues, timelines = {}, npm } = input ?? {};
  if (!Array.isArray(issues)) throw new TypeError('issues must be an array');
  if (!npm || !Array.isArray(npm.versions) || npm.time === null || typeof npm.time !== 'object') {
    throw new TypeError('npm must have a versions array and a time object');
  }
  const known = new Set(npm.versions);
  const candidates = [];
  const dropped = [];
  for (const issue of issues) {
    const body = issue.body ?? '';
    const text = `${issue.title}\n${body}`;
    let reason = null;
    if (isFeatureRequest(issue)) reason = 'feature_request';
    else if (!hasCodeSample(body)) reason = 'no_code_sample';
    else if (!EXPECTATION.test(text)) reason = 'no_expected_result';
    else if (hasOpenFixPr(timelines[issue.number])) reason = 'linked_fix_pr';
    if (reason) {
      dropped.push({ number: issue.number, reason });
      continue;
    }
    const fromText = versionFromText(text, known);
    const atCreation = fromText ? null : versionAt(npm, issue.createdAt);
    if (fromText) {
      candidates.push({ number: issue.number, title: issue.title, reportedVersion: fromText, versionSource: 'issue_text' });
    } else if (atCreation) {
      candidates.push({ number: issue.number, title: issue.title, reportedVersion: atCreation, versionSource: 'release_at_creation' });
    } else {
      dropped.push({ number: issue.number, reason: 'no_known_version' });
    }
  }
  return { candidates, dropped };
}
