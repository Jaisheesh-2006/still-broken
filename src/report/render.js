import { describeCondition } from '../tools/sonar_gate.js';
import { shortCommit } from './report_data.js';

const VERDICT_TEXT = Object.freeze({
  already_fixed: 'already fixed', still_broken: 'still broken', duplicate: 'duplicate',
  could_not_reproduce: 'could not reproduce', no_verdict: 'no verdict',
});

const pct = (x) => (typeof x === 'number' ? `${(x * 100).toFixed(1)}%` : 'not scored');
const money = (n) => `$${(typeof n === 'number' ? n : 0).toFixed(2)}`;

/**
 * The introduction the report opens with when the Reporter gave none: counts only. Pure.
 * @param {object} data  reportData's result.
 * @returns {string} 'Night <id> checked <n> issues in <h> hours: <a> already fixed, <s> still broken, <d> duplicates,
 *   <c> could not reproduce, <x> without a verdict.'
 */
export function defaultIntro(data) {
  const c = data.verdictCounts ?? {};
  return `Night ${data.nightId} checked ${data.issuesChecked} issues in ${data.hours} hours: ${c.already_fixed ?? 0} already fixed, `
    + `${c.still_broken ?? 0} still broken, ${c.duplicate ?? 0} duplicates, ${c.could_not_reproduce ?? 0} could not reproduce, `
    + `${c.no_verdict ?? 0} without a verdict.`;
}

/** The cost rows: the night, each morning pass and the total; report data from before costs shows the night alone. */
function costRows(data) {
  const c = data.costs ?? { night: data.costUsd, dup: 0, fix: 0, bisect: 0, total: data.costUsd };
  return [
    ['Cost of the night', money(c.night)], ['Cost of the duplicate check', money(c.dup)], ['Cost of the Fixer', money(c.fix)],
    ['Cost of the bisect', money(c.bisect)], ['Total cost', money(c.total)],
  ];
}

/** The honesty line of a fix that SonarQube or the CI rejected or did not confirm. */
function fixLine(v) {
  if (['sonar_timeout', 'ci_timeout'].includes(v.fixReason)) {
    return `Fix for #${v.issue} not confirmed: ${v.fixReason === 'ci_timeout' ? 'the CI' : 'the SonarQube gate'} timed out`;
  }
  if (v.fixOutcome === 'gate_failed' && v.fixConditions?.length) {
    return `Fix for #${v.issue} rejected: SonarQube gate failed: ${v.fixConditions.map(describeCondition).join('; ')}`;
  }
  return `Fix for #${v.issue} rejected: ${v.fixOutcome}`;
}

/** The sections of the report as plain data, shared by both renderers. */
function sections(data, words) {
  const reply = (view) => words?.replies?.[String(view.issue)] ?? view.reply;
  const numbers = [
    ['Issues checked', String(data.issuesChecked)],
    ...Object.entries(data.verdictCounts ?? {}).map(([k, n]) => [`Verdict: ${VERDICT_TEXT[k] ?? k}`, String(n)]),
    ['Accuracy on dev issues', pct(data.accuracy?.dev?.accuracy)],
    ['Accuracy on holdout issues (scored once, after the night)', pct(data.accuracy?.holdout?.accuracy)],
    ['SonarQube rejected agent tests', String(data.sonar?.rejectedTests ?? 0)],
    ['SonarQube gate timed out (test not judged)', String(data.sonar?.timeouts ?? 0)],
    ...(data.rechecks?.checked ? [[`Rechecked from ${data.rechecks.from.join(', ')}`, `${data.rechecks.checked}, of which ${data.rechecks.resolved} resolved`]] : []),
    ...(data.duplicateCheck?.pairs ? [['Duplicate check', `${data.duplicateCheck.pairs} pairs compared, ${data.duplicateCheck.same} the same bug`]] : []),
    ['Edits blocked by the guard hook', String(data.editsBlocked ?? 0)],
    ['Fixes waiting for approval', String(data.fixes?.waiting ?? 0)],
    ...(data.alreadyKnew?.checked > 0 ? [['SonarQube already knew (of bugs checked)', `${data.alreadyKnew.knew ?? 0} of ${data.alreadyKnew.checked}`
      + ` (${data.alreadyKnew.notChecked ?? 0} not checked: no failing line)`]] : []),
    ['Coverage change from merged tests', `${data.coverage?.change ?? 0} points over ${data.coverage?.prs ?? 0} PRs`],
    ...costRows(data),
    ['Restarts', String(data.restarts ?? 0)],
    ['Hours', String(data.hours ?? 0)],
  ];
  const honesty = [
    ...(data.honesty?.vetoes ?? []).map((v) => `Sceptic veto on #${v.issue} (attempt ${v.attempt}): ${v.reason}`),
    ...(data.perIssue ?? []).filter((v) => v.fixOutcome === 'gate_failed' || v.fixOutcome === 'refused').map(fixLine),
    ...(data.honesty?.gateTimeouts ?? []).map((g) => `SonarQube gate timed out on #${g.issue} (attempt ${g.attempt}): the test was not judged`),
    ...(data.duplicateCheck?.notChecked ?? []).map((p) => `Duplicate check of #${p.issue} and #${p.with} not done: ${p.reason}`),
    ...(data.honesty?.notRun ?? []).map((n) => `Not run for #${n.issue}: ${n.note}`),
    ...(data.honesty?.failedWorkflows ?? []).map((f) => `Workflow for #${f.issue} ended without a verdict (${f.status}${f.error ? `: ${f.error}` : ''})`),
    ...(data.sonar?.ungated ? [`${data.sonar.ungated} verdicts were reached without the SonarQube gate`] : []),
    ...(data.honesty?.unreadableLogLines ? [`${data.honesty.unreadableLogLines} log lines could not be read`] : []),
    ...(data.finished ? [] : ['The night has no night_stop line: it did not finish, so the holdout was not scored.']),
  ];
  return { reply, numbers, honesty, intro: words?.intro ?? defaultIntro(data) };
}

const UPSTREAM_COMMIT = 'https://github.com/iamkun/dayjs/commit/';

/** 'same fix as #<n>' for the already-fixed line, or ''. */
const sameFix = (v) => (v.sameFixAs ? `, same fix as #${v.sameFixAs}` : '');

/** What the 'Needs a human look' section is about. */
const NEEDS_HUMAN_NOTE = 'The test fails today, but the Sceptic thinks the report itself is mistaken. The Fixer leaves these alone.';

/** ' (from <night>)' after a fix PR another night opened, or ''. */
const fixFrom = (v) => (v.fixFrom ? ` (from ${v.fixFrom})` : '');

function prLink(pr) {
  return pr?.url ? `[#${pr.number}](${pr.url})` : 'none';
}

/**
 * The morning report as Markdown (reports/morning-<date>.md). Pure. Order: title 'Morning report: <nightId>', the
 * intro, '## Close these N issues now' (each already-fixed issue with its versions, the fixing commit (shortCommit, linked to
 * https://github.com/iamkun/dayjs/commit/<commit>) or '(version level)', ', same fix as #<n>' when sameFixAs is set, zone, test
 * PR and reply), '## Confirmed bugs' (each still-broken issue with its test PR, fix PR, followed by ' (from <fixFrom>)' when another
 * night opened it, and reply), '## Needs a human look' (only when data.needsHuman, which may be missing, has an entry: the line
 * 'The test fails today, but the Sceptic thinks the report itself is mistaken. The Fixer leaves these alone.', then one line per entry,
 * '- [#<n>](<url>) <title>: <reason>'), '## Duplicates' (each
 * duplicate with its reply; only when there is one), '## The numbers' (a two-column table; 'Duplicate check': '<pairs> pairs
 * compared, <same> the same bug' when a pair was compared; 'SonarQube already knew (of bugs checked)' only when
 * data.alreadyKnew.checked is above 0 (the check is not computed yet: no record names a failing line); the cost as five rows,
 * 'Cost of the night', 'Cost of the duplicate check', 'Cost of the Fixer', 'Cost of the bisect' and 'Total cost' (data.costs,
 * '$<2 decimals>'; without data.costs the night is data.costUsd, the passes $0.00 and the total the night's); 'SonarQube rejected agent tests' and 'SonarQube gate timed out (test not judged)' are separate rows, and a night
 * with rechecks has 'Rechecked from <nights>': '<checked>, of which <resolved> resolved'), '## Per issue' (a table: issue, verdict, reported, latest, fix, zone, test PR, gate), '## Honesty'
 * (vetoes, rejected fixes ('Fix for #<n> rejected: <outcome>'; for 'gate_failed' with fixConditions, 'Fix for #<n> rejected:
 * SonarQube gate failed: <describeCondition of each, joined by '; '>', e.g. '... failed: new_coverage 0.0 (needs 80)'; 'Fix for #<n> not confirmed: the SonarQube gate timed out'
 * or '... the CI timed out' when fixReason is 'sonar_timeout' or 'ci_timeout'), gate timeouts ('SonarQube gate timed out on
 * #<n> (attempt <a>): the test was not judged'), pairs the duplicate check could not judge ('Duplicate check of #<n> and #<with> not done: <reason>'),
 * checks not run, workflows without a verdict; 'Nothing to report.' when empty). Issue
 * titles are written as text: '|', '<', '>' and newlines are escaped or replaced.
 * @param {{ data: object, words?: { intro?: string|null, replies?: Record<string, string> }|null }} input
 * @returns {string}  Ends with '\n'.
 * @throws {TypeError} when data is not an object with a perIssue array.
 */
export function renderMarkdown(input) {
  const { data, words = null } = input ?? {};
  if (data === null || typeof data !== 'object' || !Array.isArray(data.perIssue)) throw new TypeError('data must be report data');
  const s = sections(data, words);
  const text = (t) => String(t ?? '').replace(/\r?\n/g, ' ').replaceAll('|', '\\|').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const out = [`# Morning report: ${data.nightId}`, '', text(s.intro), ''];
  out.push(`## Close these ${data.closeNow.length} issues now`, '');
  for (const v of data.closeNow) {
    out.push(`### [#${v.issue}](${v.url}) ${text(v.title)}`, '',
      `Fails on ${v.versions.reported}, fixed in **${v.versions.fix ?? 'unknown'}**${v.commit ? ` by commit [\`${shortCommit(v.commit)}\`](${UPSTREAM_COMMIT}${v.commit})` : ' (version level)'}`
      + `${sameFix(v)}, zone ${v.tz ?? 'UTC'}. Test PR: ${prLink(v.testPr)}.`, '', `> ${text(s.reply(v))}`, '');
  }
  out.push('## Confirmed bugs', '');
  if (data.confirmed.length === 0) out.push('None tonight.', '');
  for (const v of data.confirmed) {
    out.push(`### [#${v.issue}](${v.url}) ${text(v.title)}`, '', `Test PR: ${prLink(v.testPr)}. Fix PR: ${prLink(v.fixPr)}${fixFrom(v)}.`, '',
      `> ${text(s.reply(v))}`, '');
  }
  if (data.needsHuman?.length) {
    out.push('## Needs a human look', '', NEEDS_HUMAN_NOTE, '');
    out.push(...data.needsHuman.map((v) => `- [#${v.issue}](${v.url}) ${text(v.title)}: ${text(v.reason)}`), '');
  }
  if (data.duplicates?.length) out.push('## Duplicates', '');
  for (const v of data.duplicates ?? []) out.push(`### [#${v.issue}](${v.url}) ${text(v.title)}`, '', `> ${text(s.reply(v))}`, '');
  out.push('## The numbers', '', '| | |', '|---|---|', ...s.numbers.map(([k, n]) => `| ${k} | ${n} |`), '');
  out.push('## Per issue', '', '| Issue | Verdict | Reported | Latest | Fix | Zone | Test PR | Gate |', '|---|---|---|---|---|---|---|---|');
  for (const v of data.perIssue) {
    out.push(`| [#${v.issue}](${v.url}) | ${VERDICT_TEXT[v.verdict ?? 'no_verdict']} | ${v.versions.reported ?? '-'} | ${v.versions.latest ?? '-'} `
      + `| ${v.versions.fix ?? '-'} | ${v.tz ?? '-'} | ${prLink(v.testPr)} | ${v.gate ? `${v.gate.outcome} ${v.gate.reason ?? ''}`.trim() : v.gateMode} |`);
  }
  out.push('', '## Honesty', '', ...(s.honesty.length ? s.honesty.map((h) => `- ${text(h)}`) : ['Nothing to report.']), '');
  return `${out.join('\n')}\n`.replace(/\n{3,}/g, '\n\n');
}

const escapeHtml = (t) => String(t ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/github\.com\//.test(u) ? escapeHtml(u) : null);
const link = (u, label) => (safeUrl(u) ? `<a href="${safeUrl(u)}">${escapeHtml(label)}</a>` : escapeHtml(label));

/**
 * The same report as one self-contained HTML page for GitHub Pages (inline CSS, no script). Pure. Every text from a
 * record (titles, reasons, replies) is HTML-escaped; only https://github.com/ links become anchors.
 * @param {{ data: object, words?: object|null }} input  As renderMarkdown.
 * @returns {string} '<!doctype html>...' with the same sections, in the same order, as renderMarkdown.
 * @throws {TypeError} as renderMarkdown.
 */
export function renderHtml(input) {
  const { data, words = null } = input ?? {};
  if (data === null || typeof data !== 'object' || !Array.isArray(data.perIssue)) throw new TypeError('data must be report data');
  const s = sections(data, words);
  const issueCard = (v, extra) => `<article><h3>${link(v.url, `#${v.issue}`)} ${escapeHtml(v.title)}</h3><p>${extra}</p>`
    + `<blockquote>${escapeHtml(s.reply(v))}</blockquote></article>`;
  const pr = (p) => (p?.url ? link(p.url, `#${p.number}`) : 'none');
  const rows = data.perIssue.map((v) => `<tr><td>${link(v.url, `#${v.issue}`)}</td><td>${escapeHtml(VERDICT_TEXT[v.verdict ?? 'no_verdict'])}</td>`
    + `<td>${escapeHtml(v.versions.reported ?? '-')}</td><td>${escapeHtml(v.versions.latest ?? '-')}</td><td>${escapeHtml(v.versions.fix ?? '-')}</td>`
    + `<td>${escapeHtml(v.tz ?? '-')}</td><td>${pr(v.testPr)}</td><td>${escapeHtml(v.gate ? `${v.gate.outcome} ${v.gate.reason ?? ''}` : v.gateMode)}</td></tr>`);
  return [
    '<!doctype html>', '<html lang="en">', '<head>', '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Still Broken? Morning report ${escapeHtml(data.nightId)}</title>`,
    '<style>body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse}'
      + 'td,th{border:1px solid #ccc;padding:.25rem .5rem;text-align:left}blockquote{border-left:4px solid #ccc;margin:0;padding-left:1rem}</style>',
    '</head>', '<body>',
    `<h1>Morning report: ${escapeHtml(data.nightId)}</h1>`, `<p>${escapeHtml(s.intro)}</p>`,
    `<h2>Close these ${data.closeNow.length} issues now</h2>`,
    ...data.closeNow.map((v) => issueCard(v, `Fails on ${escapeHtml(v.versions.reported)}, fixed in <strong>${escapeHtml(v.versions.fix ?? 'unknown')}</strong>`
      + `${v.commit ? ` by commit <code>${link(`${UPSTREAM_COMMIT}${v.commit}`, shortCommit(v.commit))}</code>` : ' (version level)'}${sameFix(v)}, zone ${escapeHtml(v.tz ?? 'UTC')}. Test PR: ${pr(v.testPr)}.`)),
    '<h2>Confirmed bugs</h2>',
    ...(data.confirmed.length ? data.confirmed.map((v) => issueCard(v, `Test PR: ${pr(v.testPr)}. Fix PR: ${pr(v.fixPr)}${escapeHtml(fixFrom(v))}.`)) : ['<p>None tonight.</p>']),
    ...(data.needsHuman?.length ? ['<h2>Needs a human look</h2>', `<p>${NEEDS_HUMAN_NOTE}</p>`,
      `<ul>${data.needsHuman.map((v) => `<li>${link(v.url, `#${v.issue}`)} ${escapeHtml(v.title)}: ${escapeHtml(v.reason)}</li>`).join('')}</ul>`] : []),
    ...(data.duplicates?.length ? ['<h2>Duplicates</h2>', ...data.duplicates.map((v) => issueCard(v, `Duplicate of ${escapeHtml(`#${v.duplicateOf}`)}.`))] : []),
    '<h2>The numbers</h2>', '<table>', ...s.numbers.map(([k, n]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(n)}</td></tr>`), '</table>',
    '<h2>Per issue</h2>', '<table>', '<tr><th>Issue</th><th>Verdict</th><th>Reported</th><th>Latest</th><th>Fix</th><th>Zone</th><th>Test PR</th><th>Gate</th></tr>',
    ...rows, '</table>',
    '<h2>Honesty</h2>', s.honesty.length ? `<ul>${s.honesty.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>` : '<p>Nothing to report.</p>',
    '</body>', '</html>', '',
  ].join('\n');
}
