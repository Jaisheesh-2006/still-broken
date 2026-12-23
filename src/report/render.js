import { MAX_FIX_ADDED_LINES } from '../agents/fixer.js';
import { describeCondition } from '../tools/sonar_gate.js';
import { shortCommit } from './report_data.js';

const VERDICT_TEXT = Object.freeze({
  already_fixed: 'already fixed', still_broken: 'still broken', duplicate: 'duplicate',
  could_not_reproduce: 'could not reproduce', no_verdict: 'no verdict',
});

const pct = (x) => (typeof x === 'number' ? `${(x * 100).toFixed(1)}%` : 'not scored');
const money = (n) => `$${(typeof n === 'number' ? n : 0).toFixed(2)}`;

const GREETING = 'Good morning. Here is what happened while you were asleep.';
const ABOUT = Object.freeze({ text: 'How it works', url: 'https://github.com/Jaisheesh-2006/still-broken' });
const TITLE = 'Still Broken? Morning report';
/** The handover's three headings, in their order. */
export const HANDOVER_HEADINGS = Object.freeze(['Needs you', 'What went wrong', 'The night crew']);
const FIX_TIMEOUTS = new Set(['sonar_timeout', 'ci_timeout']);
const count = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listOf = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && typeof x === 'object') : []);

/** '#a', '#a and #b', '#a, #b and #c'; past five, '#1, #2, #3, #4, #5 and <n> more'. */
function issueList(issues) {
  const tags = issues.slice(0, 5).map((n) => `#${n}`);
  if (issues.length > 5) return `${tags.join(', ')} and ${issues.length - 5} more`;
  return tags.length < 2 ? tags.join('') : `${tags.slice(0, -1).join(', ')} and ${tags.at(-1)}`;
}

/** The night's length: '<h> h <m> min', '<h> h' or '<m> min'. */
function nightLength(data) {
  const ms = Date.parse(data.endedAt) - Date.parse(data.startedAt);
  const minutes = Number.isFinite(ms) && ms >= 0 ? Math.floor(ms / 60_000) : Math.round(count(data.hours) * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const isDraftFix = (v) => (v.fixFrom ?? null) !== null || v.fixOutcome === 'opened' || v.fixOutcome === 'updated';
const isDroppedFix = (v) => v.fixOutcome === 'refused' || (v.fixOutcome === 'gate_failed' && !FIX_TIMEOUTS.has(v.fixReason));
const isTimedOutFix = (v) => v.fixOutcome === 'gate_failed' && FIX_TIMEOUTS.has(v.fixReason);

function dropCause(v) {
  if (v.fixOutcome === 'refused') return 'our own checks';
  return String(v.fixReason ?? '').startsWith('ci_') ? 'the CI' : 'SonarQube';
}

/** A first sentence the Sceptic's best line prefers: it says 'cannot' or "can't". */
const REFUSAL = /cannot|can['\u2019]t/i;

const firstSentence = (text) => {
  const t = String(text ?? '').trim();
  return /^[\s\S]*?[.!?](?=\s|$)/.exec(t)?.[0] ?? t;
};

/** The commit most closeNow entries share, { commit, n }, or null; a tie goes to the earliest. */
function biggestCommitGroup(closeNow) {
  const counts = new Map();
  for (const v of closeNow) if (typeof v.commit === 'string' && v.commit !== '') counts.set(v.commit, (counts.get(v.commit) ?? 0) + 1);
  let best = null;
  for (const [commit, n] of counts) if (best === null || n > best.n) best = { commit, n };
  return best;
}

/** The draft fixes the report lists: views with another night's waiting fix PR, or this night's fix 'opened' or 'updated'. */
const draftFixes = (data) => listOf(data.perIssue).filter(isDraftFix);

function needsYouLines(data, drafts) {
  const closeNow = listOf(data.closeNow);
  const lines = [];
  if (closeNow.length) {
    const group = biggestCommitGroup(closeNow);
    lines.push({
      key: 'close', lead: `${plural(closeNow.length, 'report')} to close`, target: 'close',
      rest: group && group.n >= 2 ? `, ${group.n} of them fixed by one old commit (${shortCommit(group.commit)}).` : '.',
    });
  }
  if (drafts.length) lines.push({ key: 'fixes', lead: `${plural(drafts.length, 'draft fix', 'draft fixes')} to review`, rest: '.', target: 'fixes' });
  const mistaken = listOf(data.needsHuman).length;
  if (mistaken) {
    lines.push({ key: 'mistaken', lead: `${plural(mistaken, 'report')} the Sceptic thinks ${mistaken === 1 ? 'is' : 'are'} mistaken`, rest: '.', target: 'human' });
  }
  return lines.length ? lines : [{ key: 'nothing', lead: 'Nothing needs you this morning.', rest: '', target: null }];
}

function wentWrongLines(data, noAnswer, dropped) {
  const views = listOf(data.perIssue);
  const lines = [];
  const weak = views.filter((v) => v.verdict === 'could_not_reproduce' && String(v.reason ?? '').startsWith('weak_test')).length;
  if (noAnswer) lines.push({ key: 'no_answer', text: `${plural(noAnswer, 'report')} got no answer${weak ? `, ${weak} of them because the test was too weak` : ''}.` });
  const checked = count(data.rechecks?.checked);
  const resolved = count(data.rechecks?.resolved);
  if (checked) {
    lines.push({ key: 'rechecks', text: `We retried ${plural(checked, 'report')} that earlier nights could not settle, and solved ${resolved || 'none'}.` });
  }
  if (dropped.length) {
    const groups = new Map();
    for (const v of dropped) groups.set(dropCause(v), [...(groups.get(dropCause(v)) ?? []), v.issue]);
    const fixes = plural(dropped.length, 'fix', 'fixes');
    const [[cause, issues], ...more] = [...groups];
    lines.push({
      key: 'dropped',
      text: more.length === 0 ? `${fixes} dropped by ${cause}: ${issueList(issues)}.`
        : `${fixes} dropped: ${[...groups].map(([c, i]) => `${issueList(i)} by ${c}`).join('; ')}.`,
    });
  }
  const timedOut = [...listOf(data.honesty?.gateTimeouts).map((g) => g.issue), ...views.filter(isTimedOutFix).map((v) => v.issue)];
  if (timedOut.length) lines.push({ key: 'timeouts', text: `${plural(timedOut.length, 'gate')} timed out before judging: ${issueList([...new Set(timedOut)])}.` });
  const parts = [];
  if (data.finished !== true) parts.push('the night did not finish');
  const noVerdict = views.filter((v) => (v.verdict ?? null) === null).map((v) => v.issue);
  if (noVerdict.length) parts.push(`${issueList(noVerdict)} without a verdict`);
  const notStarted = Number(/(\d{1,9}) not started/.exec(String(data.stopLine ?? ''))?.[1] ?? 0);
  if (notStarted > 0) parts.push(`${plural(notStarted, 'report')} not started`);
  if (parts.length) lines.push({ key: 'unfinished', text: `Unfinished: ${parts.join('; ')}.` });
  return lines.length ? lines : [{ key: 'nothing', text: 'Nothing went wrong.' }];
}

/** The Sceptic's vetoes: honesty.vetoes without its crashes (a reason starting with 'sceptic_failed'). */
const scepticVetoes = (data) => listOf(data.honesty?.vetoes).filter((v) => !String(v.reason ?? '').startsWith('sceptic_failed'));

/** The Sceptic's best line, { issue, sentence }, or null without one; chosen as handover's crew JSDoc says. */
function bestLine(data) {
  const firsts = scepticVetoes(data).map((v) => ({ issue: v.issue, sentence: firstSentence(v.reason) })).filter((x) => x.sentence !== '');
  const shortestOf = (xs) => xs.reduce((best, x) => (best === null || x.sentence.length < best.sentence.length ? x : best), null);
  return shortestOf(firsts.filter((x) => REFUSAL.test(x.sentence))) ?? shortestOf(firsts);
}

function crewLines(data, drafts, dropped) {
  const vetoes = scepticVetoes(data);
  const best = bestLine(data);
  const sceptic = `turned down ${vetoes.length ? plural(vetoes.length, 'test') : 'no tests'}.`
    + (best ? ` Best line: \u201c${best.sentence}\u201d (#${best.issue})` : '');
  const sonar = data.sonar ?? {};
  const gated = count(sonar.testsGated);
  return [
    { name: 'Sceptic', title: 'professional pessimist', text: sceptic },
    {
      name: 'Fixer', title: `optimist with a ${MAX_FIX_ADDED_LINES}-line limit`,
      text: `${drafts.length ? plural(drafts.length, 'draft') : 'no drafts'} waiting, ${dropped.length || 'none'} dropped.`,
    },
    {
      name: 'SonarQube', title: 'the referee',
      text: `checked ${gated ? plural(gated, 'test') : 'no tests'}, rejected ${count(sonar.rejectedTests) || 'none'}, ${count(sonar.timeouts) || 'none'} timed out.`,
    },
  ];
}

/**
 * The handover the report opens with: what the night did and what needs the reader. Every word and number is written by
 * code from reportData's result (no model). Pure. A missing count counts as 0 and a missing list as [].
 * "(s)" below means the singular for 1 and the plural otherwise ('1 report', '2 reports'; 'fix'/'fixes').
 * @param {object} data  reportData's result.
 * @returns {{ greeting: string, summary: string, about: { text: string, url: string },
 *   big: Array<{ key: string, label: string, count: number }>,
 *   needsYou: Array<{ key: string, lead: string, rest: string, target: 'close'|'fixes'|'human'|null }>,
 *   wentWrong: Array<{ key: string, text: string }>, crew: Array<{ name: string, title: string, text: string }>,
 *   words: number }}  Plain JSON:
 *   greeting: 'Good morning. Here is what happened while you were asleep.'
 *   summary: '<length>, <n> old dayjs bug report(s) rechecked, $<total> in total, <restarts>.'
 *   about: always { text: 'How it works', url: 'https://github.com/Jaisheesh-2006/still-broken' }: the line under the
 *     summary that tells a new reader what this is.
 *     <length>: the whole minutes from startedAt to endedAt (rounded down) as '<h> h <m> min', '<h> h' when m is 0, or
 *       '<m> min' under an hour; when either time is missing or unreadable, data.hours * 60 rounded ('0 min' for none).
 *     <n>: issuesChecked. <total>: costs.total, else costUsd, else 0, with 2 decimals.
 *     <restarts>: 'no restarts', '1 restart' or '<n> restarts'.
 *   big: always three, in order: { key: 'already_fixed', label: 'already fixed', count: verdictCounts.already_fixed },
 *     { key: 'still_broken', label: 'still broken', count: verdictCounts.still_broken },
 *     { key: 'no_answer', label: 'no answer', count: verdictCounts.could_not_reproduce + verdictCounts.no_verdict }.
 *   needsYou: in this order, each left out when its count is 0; the line's text is lead + rest.
 *     'close': lead '<n> report(s) to close', n = closeNow.length; rest ', <k> of them fixed by one old commit
 *       (<shortCommit(commit)>).' when k >= 2, else '.'; k = the most closeNow entries sharing one non-empty commit (a
 *       tie goes to the commit that appears first in closeNow); target 'close'.
 *     'fixes': lead '<n> draft fix(es) to review', rest '.', target 'fixes'; n = the draft fixes: perIssue views with fixFrom
 *       set, or fixOutcome 'opened' or 'updated' (with reportData's data, n = fixes.waiting).
 *     'mistaken': lead '<n> report(s) the Sceptic thinks is mistaken' ('are' for n other than 1), rest '.', target 'human'
 *       (the 'Needs a human look' section); n = needsHuman.length.
 *     With none of them: [{ key: 'nothing', lead: 'Nothing needs you this morning.', rest: '', target: null }].
 *   wentWrong: in this order, each left out when its count is 0:
 *     'no_answer': '<n> report(s) got no answer.' (n as big's no_answer), or, when w > 0, '<n> report(s) got no answer, <w>
 *       of them because the test was too weak.'; w = perIssue views with verdict 'could_not_reproduce' whose reason starts
 *       with 'weak_test'.
 *     'rechecks': 'We retried <c> report(s) that earlier nights could not settle, and solved <r>.' (rechecks.checked and
 *       .resolved; r 0 is written 'none').
 *     'dropped': '<n> fix(es) dropped by <cause>: <issues>.' Dropped fixes: perIssue views with fixOutcome 'refused', or
 *       'gate_failed' with a fixReason other than 'sonar_timeout' and 'ci_timeout'. cause: 'our own checks' for 'refused'
 *       (the guard hook or the secrets scan); 'the CI' when fixReason starts with 'ci_'; else 'SonarQube'. Several causes:
 *       '<n> fix(es) dropped: <issues> by <cause>; <issues> by <cause>.', in the order each cause first appears in perIssue.
 *     'timeouts': '<n> gate(s) timed out before judging: <issues>.'; n = honesty.gateTimeouts.length + the perIssue views
 *       with fixOutcome 'gate_failed' and fixReason 'sonar_timeout' or 'ci_timeout'; <issues>: their issue numbers, each once,
 *       the gate timeouts first.
 *     'unfinished': 'Unfinished: <parts joined by '; '>.' with these parts, in order, each only when it applies: 'the night
 *       did not finish' (finished is not true); '<issues> without a verdict' (perIssue views with verdict null); '<k>
 *       report(s) not started' (stopLine contains '<k> not started' with k > 0).
 *     With none of them: [{ key: 'nothing', text: 'Nothing went wrong.' }].
 *     <issues>: '#a', '#a and #b', '#a, #b and #c'; more than five: the first five, then ' and <rest> more'
 *       ('#1, #2, #3, #4, #5 and 2 more').
 *   crew: always three, in order:
 *     { name: 'Sceptic', title: 'professional pessimist', text: 'turned down <n> test(s). Best line: \u201c<sentence>\u201d
 *       (#<issue>)' }: the vetoes are honesty.vetoes without those whose reason starts with 'sceptic_failed' (crashes);
 *       <sentence> is the shortest first sentence, among their reasons' first sentences, that contains 'cannot' or "can't"
 *       (any case; the apostrophe straight ' or curly \u2019); when none does, the shortest first sentence of all. It is
 *       quoted exactly (a reason's first sentence runs to its first '.', '!' or '?' followed by a space or the end; a reason
 *       without one is its first sentence), and <issue> is its veto's issue; on a tie, the earlier veto. No vetoes: 'turned
 *       down no tests.' (no quote).
 *     { name: 'Fixer', title: 'optimist with a <MAX_FIX_ADDED_LINES>-line limit', text: '<d> draft(s) waiting, <x> dropped.' }:
 *       d = the draft fixes ('no drafts' for 0), x = the dropped fixes ('none' for 0).
 *     { name: 'SonarQube', title: 'the referee', text: 'checked <t> test(s), rejected <r>, <o> timed out.' }: t =
 *       sonar.testsGated ('no tests' for 0), r = sonar.rejectedTests and o = sonar.timeouts ('none' for 0).
 *   words: the number of whitespace-separated tokens holding a letter or digit, over the greeting, the summary, about.text, each big
 *     '<count> <label>', the three HANDOVER_HEADINGS, each needsYou lead + rest, each wentWrong text and each crew
 *     '<name>, <title>: <text>'.
 * @throws {TypeError} when data is not an object with a perIssue array.
 * @example handover(data).summary  // → '6 h 27 min, 114 old dayjs bug reports rechecked, $29.42 in total, no restarts.'
 * @example handover(quietNight).wentWrong  // → [{ key: 'nothing', text: 'Nothing went wrong.' }]
 * @example handover(data).needsYou[0]  // → { key: 'close', lead: '20 reports to close', rest: ', 5 of them fixed by one old commit (71bed155ed).', target: 'close' }
 */
export function handover(data) {
  if (data === null || typeof data !== 'object' || !Array.isArray(data.perIssue)) throw new TypeError('data must be report data');
  const c = data.verdictCounts ?? {};
  const noAnswer = count(c.could_not_reproduce) + count(c.no_verdict);
  const total = typeof data.costs?.total === 'number' ? data.costs.total : count(data.costUsd);
  const restarts = count(data.restarts);
  const drafts = draftFixes(data);
  const dropped = listOf(data.perIssue).filter(isDroppedFix);
  const result = {
    greeting: GREETING,
    summary: `${nightLength(data)}, ${plural(count(data.issuesChecked), 'old dayjs bug report')} rechecked, ${money(total)} in total, `
      + `${restarts ? plural(restarts, 'restart') : 'no restarts'}.`,
    about: { ...ABOUT },
    big: [
      { key: 'already_fixed', label: 'already fixed', count: count(c.already_fixed) },
      { key: 'still_broken', label: 'still broken', count: count(c.still_broken) },
      { key: 'no_answer', label: 'no answer', count: noAnswer },
    ],
    needsYou: needsYouLines(data, drafts),
    wentWrong: wentWrongLines(data, noAnswer, dropped),
    crew: crewLines(data, drafts, dropped),
  };
  const texts = [result.greeting, result.summary, result.about.text, ...result.big.map((b) => `${b.count} ${b.label}`), ...HANDOVER_HEADINGS,
    ...result.needsYou.map((n) => n.lead + n.rest), ...result.wentWrong.map((w) => w.text), ...result.crew.map((m) => `${m.name}, ${m.title}: ${m.text}`)];
  return { ...result, words: texts.join(' ').split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length };
}

const CLOSE_NOTE = 'dayjs fixed these in the past, and the reports stayed open.';
const FIXES_NOTE = 'Our Fixer wrote these. None is merged: each waits for your review.';
const closeHeading = (n) => `Already fixed: ${n} you can close`;
const fixesHeading = (n) => `Draft fixes: ${n} to review`;
/** GitHub's anchor for a Markdown heading: lower case, punctuation dropped, spaces as '-'. */
const slug = (heading) => heading.toLowerCase().replace(/[^\p{L}\p{N} -]/gu, '').replaceAll(' ', '-');
const VOICE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(mp3|ogg|m4a|wav)$/;
const VOICE_LABEL = 'Listen to this report (voice by ElevenLabs)';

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
const NEEDS_HUMAN_HEADING = 'Needs a human look';

/** ' (from <night>)' after a fix PR another night opened, or ''. */
const fixFrom = (v) => (v.fixFrom ? ` (from ${v.fixFrom})` : '');

function prLink(pr) {
  return pr?.url ? `[#${pr.number}](${pr.url})` : 'none';
}

/** 'Fixed in' of the already-fixed table: the version, then the commit or '(version level)'. */
const fixedIn = (v, version, commit) => `${version(v.versions?.fix ?? 'unknown')}${v.commit ? ` by ${commit(v.commit)}` : ' (version level)'}`;

/** The handover and the two tables as Markdown lines; text escapes a value for Markdown. */
function markdownHandover(data, text) {
  const h = handover(data);
  const closeNow = listOf(data.closeNow);
  const drafts = draftFixes(data);
  const anchors = {
    close: `#${slug(closeHeading(closeNow.length))}`, fixes: `#${slug(fixesHeading(drafts.length))}`, human: `#${slug(NEEDS_HUMAN_HEADING)}`,
  };
  const row = (cells) => `| ${cells.join(' | ')} |`;
  const issue = (v) => `[#${v.issue}](${v.url})`;
  const commit = (c) => `[\`${shortCommit(c)}\`](${UPSTREAM_COMMIT}${c})`;
  return [
    h.greeting, '', h.summary, '', `[${h.about.text}](${h.about.url})`, '', h.big.map((b) => `**${b.count}** ${b.label}`).join(' · '), '',
    `## ${HANDOVER_HEADINGS[0]}`, '', ...h.needsYou.map((n) => `- ${n.target ? `[${n.lead}](${anchors[n.target]})` : n.lead}${n.rest}`), '',
    `## ${HANDOVER_HEADINGS[1]}`, '', ...h.wentWrong.map((w) => `- ${text(w.text)}`), '',
    `## ${HANDOVER_HEADINGS[2]}`, '', ...h.crew.map((m) => `- **${m.name}**, *${m.title}*: ${text(m.text)}`), '',
    `## ${closeHeading(closeNow.length)}`, '', CLOSE_NOTE, '',
    ...(closeNow.length ? [row(['Issue', 'Title', 'Fixed in', 'Test PR']), row(['---', '---', '---', '---']),
      ...closeNow.map((v) => row([issue(v), text(v.title), fixedIn(v, text, commit), prLink(v.testPr)]))] : ['None tonight.']), '',
    `## ${fixesHeading(drafts.length)}`, '', FIXES_NOTE, '',
    ...(drafts.length ? [row(['Issue', 'Title', 'Fix PR']), row(['---', '---', '---']),
      ...drafts.map((v) => row([issue(v), text(v.title), `${prLink(v.fixPr)}${text(fixFrom(v))}`]))] : ['None tonight.']), '',
  ];
}

/**
 * The morning report as Markdown (reports/morning-<date>.md). Pure. Order: title '# Still Broken? Morning report: <nightId>',
 * then the handover (handover(data)): the greeting, the summary and the line '[How it works](<about.url>)', each its own
 * paragraph; the big numbers on one line,
 * '**<count>** <label>' joined by ' · '; '## Needs you' with one '- ' line per needsYou entry, its lead linked to its
 * section's heading anchor when target is set ('[<lead>](#already-fixed-<n>-you-can-close)' for 'close',
 * '[<lead>](#draft-fixes-<n>-to-review)' for 'fixes', '[<lead>](#needs-a-human-look)' for 'human') and followed by its rest; '## What went wrong' with one '- <text>'
 * line per wentWrong entry; '## The night crew' with one '- **<name>**, *<title>*: <text>' line per crew entry.
 * Then two tables, always there: '## Already fixed: <closeNow.length> you can close', the line 'dayjs fixed these in the
 * past, and the reports stayed open.', and a table 'Issue | Title | Fixed in | Test PR' with one row per closeNow entry, in
 * its order (Fixed in: versions.fix ('unknown' when null), then ' by [`<shortCommit>`](https://github.com/iamkun/dayjs/commit/<commit>)'
 * or ' (version level)'; Test PR as elsewhere, 'none' when missing); '## Draft fixes: <n> to review' (n = the draft fixes,
 * as handover's), the line 'Our Fixer wrote these. None is merged: each waits for your review.', and a table
 * 'Issue | Title | Fix PR' with one row per draft fix, by issue (dropped fixes are not draft fixes; a fix PR another night
 * opened is followed by ' (from <fixFrom>)', as in 'Confirmed bugs'). An empty table is
 * the line 'None tonight.' instead. Then, as before, the intro, '## Close these N issues now' (each already-fixed issue with its versions, the fixing commit (shortCommit, linked to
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
  const out = [`# ${TITLE}: ${data.nightId}`, '', ...markdownHandover(data, text), text(s.intro), ''];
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
    out.push(`## ${NEEDS_HUMAN_HEADING}`, '', NEEDS_HUMAN_NOTE, '');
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

const CSS = [
  ':root{color-scheme:light dark;--bg:#f4f2ec;--card:#fffdf8;--ink:#1c2333;--muted:#5d6678;--line:#ddd8cc;--lamp:#a8620a;',
  '--fixed:#1d7a4c;--broken:#b3362f;--none:#5d6678;--link:#1f5fae}',
  '@media (prefers-color-scheme:dark){:root{--bg:#0e1320;--card:#161d2d;--ink:#e5e8ef;--muted:#9aa3b6;--line:#2a3346;',
  '--lamp:#f2b84b;--fixed:#5fd39a;--broken:#ff8578;--none:#a3abbd;--link:#8cb8ff}}',
  '*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}',
  'body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}',
  'main{max-width:72rem;margin:0 auto;padding:1rem 1.25rem 3rem}a{color:var(--link)}',
  'h1{font-size:.8rem;letter-spacing:.08em;text-transform:uppercase;color:var(--lamp);margin:.25rem 0 .5rem;font-weight:600}',
  'h2{font-size:1.05rem;margin:0 0 .4rem}h3{font-size:1rem;margin:.75rem 0 .25rem}',
  '.greet{font-size:1.55rem;font-weight:650;margin:0;line-height:1.25}.summary{color:var(--muted);margin:.2rem 0 .15rem}',
  '.about{margin:0 0 .6rem;font-size:.9rem}',
  '.voice{margin:0 0 .6rem}.voice figcaption{font-size:.85rem;color:var(--muted)}.voice audio{width:100%;max-width:26rem;height:2.2rem}',
  '.big{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.75rem;margin:0 0 .75rem}',
  '.stat{background:var(--card);border:1px solid var(--line);border-radius:.75rem;padding:.5rem .9rem;border-top:4px solid var(--c)}',
  '.stat b{display:block;font-size:2.3rem;line-height:1.1;color:var(--c);font-variant-numeric:tabular-nums}.stat span{color:var(--muted)}',
  '.fixed{--c:var(--fixed)}.broken{--c:var(--broken)}.none{--c:var(--none)}',
  '.cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.75rem;margin-bottom:.75rem}',
  '.card{background:var(--card);border:1px solid var(--line);border-radius:.75rem;padding:.7rem .95rem}',
  '.card ul{margin:0;padding-left:1.1rem}.card li{margin:.15rem 0}.needs{border-left:4px solid var(--lamp)}',
  '.crew li::marker{color:var(--lamp)}.crew i{color:var(--muted)}.tables{margin-top:1.5rem;display:grid;gap:.75rem}',
  '.note{color:var(--muted);margin:0 0 .5rem}table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}',
  '.tables table{display:table}td,th{border-bottom:1px solid var(--line);padding:.3rem .5rem;text-align:left;vertical-align:top}',
  'th{color:var(--muted);font-weight:600}code{font-size:.9em}',
  '.full{margin-top:1.5rem}.full>p{color:var(--muted)}details{background:var(--card);border:1px solid var(--line);border-radius:.75rem;margin:.5rem 0;padding:.4rem .95rem}',
  'summary{cursor:pointer;display:flex;align-items:center;gap:.6rem}summary h2{display:inline;margin:0}',
  'summary .n{font-size:.8rem;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:0 .5rem}',
  'blockquote{border-left:3px solid var(--line);margin:0;padding-left:.8rem;color:var(--muted)}',
  '.comic{margin-top:.75rem}.panels{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.75rem;list-style:none;margin:0;padding:0}',
  '.panel{background:var(--bg);border:1px solid var(--line);border-radius:.6rem;padding:.6rem .75rem;display:flex;flex-direction:column}',
  '.panel .when{font-size:.75rem;letter-spacing:.08em;text-transform:uppercase;color:var(--lamp);margin:0 0 .25rem;font-weight:600}',
  '.panel svg{display:block;width:100%;max-width:9rem;height:auto;margin:0 auto}.panel .who{margin:.3rem 0 0;font-size:.9rem;color:var(--muted)}',
  '.say{position:relative;margin:.65rem 0 0;background:var(--card);border:1px solid var(--line);border-radius:.75rem;padding:.45rem .65rem}',
  '.say::before{content:"";position:absolute;top:-.42rem;left:1.2rem;width:.75rem;height:.75rem;background:var(--card);',
  'border-left:1px solid var(--line);border-top:1px solid var(--line);transform:rotate(45deg)}',
  '.panel svg .s{fill:none;stroke:var(--ink);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}',
  '.panel svg .p{fill:var(--card);stroke:var(--ink);stroke-width:2.5;stroke-linejoin:round}.panel svg .f{fill:var(--ink)}',
  '.panel svg .l{fill:var(--lamp)}.panel svg .d{fill:#0b0f18}.panel svg .g{fill:var(--lamp);opacity:.22}',
  '.panel svg .c{fill:#4b3b8f;stroke:#2c2259;stroke-width:2.5;stroke-linejoin:round}',
  '.panel svg .r{fill:none;stroke:#7a68c4;stroke-width:2.5;stroke-linecap:round}',
  '@media (max-width:760px){main{padding:.75rem .9rem 2rem}.cols,.panels{grid-template-columns:minmax(0,1fr)}.greet{font-size:1.3rem}.stat b{font-size:1.8rem}.big{gap:.5rem}',
  '.stat{padding:.4rem .6rem}.tables table,.tables tbody,.tables tr,.tables td{display:block;width:100%}.tables thead{display:none}',
  '.tables tr{border-bottom:1px solid var(--line);padding:.35rem 0}.tables td{border:0;padding:.05rem 0}',
  '.tables td::before{content:attr(data-label) ": ";color:var(--muted)}}',
].join('');

const COMIC_TITLE = 'The night in three panels, by Team Doom';
const svg = (body) => `<svg viewBox="0 0 120 100" aria-hidden="true" focusable="false">${body}</svg>`;
/** Original, simple characters: a boxy robot, a hooded figure with a lantern, a sleepy maintainer with a mug. */
const ROBOT = svg('<line class="s" x1="60" y1="9" x2="60" y2="20"/><circle class="l" cx="60" cy="7" r="4"/>'
  + '<rect class="p" x="40" y="20" width="40" height="30" rx="6"/><circle class="f" cx="52" cy="33" r="3"/>'
  + '<circle class="f" cx="68" cy="33" r="3"/><path class="s" d="M51 41q9 7 18 0"/>'
  + '<rect class="p" x="44" y="54" width="32" height="28" rx="4"/><path class="s" d="M53 68l5 5 9-10"/>'
  + '<path class="s" d="M44 60L30 46M76 60l14-14M52 82v12M68 82v12"/>');
const HOODED = svg('<circle class="g" cx="97" cy="68" r="15"/>'
  + '<path class="c" d="M60 8C38 8 32 28 35 50L28 94h64L85 50C88 28 82 8 60 8z"/>'
  + '<path class="r" d="M60 72V92M48 70l-4 22M72 70l4 22"/><ellipse class="r" cx="60" cy="38" rx="16" ry="18"/>'
  + '<ellipse class="d" cx="60" cy="39" rx="12" ry="14"/><circle class="l" cx="55" cy="39" r="2"/>'
  + '<circle class="l" cx="65" cy="39" r="2"/><path class="s" d="M82 64l15-8v6"/>'
  + '<rect class="l" x="92" y="62" width="10" height="13" rx="2"/><path class="s" d="M89 62h16M89 75h16"/>');
const SLEEPY = svg('<path class="p" d="M36 94q0-34 24-36q24 2 24 36z"/><circle class="p" cx="60" cy="36" r="16"/>'
  + '<path class="s" d="M46 26q3-9 8-4q3-8 8-1q4-7 8 2"/><path class="s" d="M51 35q3 2 6 0M63 35q3 2 6 0"/>'
  + '<ellipse class="f" cx="60" cy="44" rx="3" ry="2.5"/><path class="s" d="M88 12h7l-7 7h7M98 4h5l-5 5h5"/>'
  + '<rect class="l" x="66" y="66" width="14" height="16" rx="2"/><path class="s" d="M80 70q6 0 6 5t-6 5"/>'
  + '<path class="s" d="M70 62q-3-4 0-8M76 62q-3-4 0-8"/>');

/** The three-panel comic from the Sceptic's best line and the counts; [] when there is no best line. */
function comicPanels(best, toClose, toReview) {
  if (!best) return [];
  const panel = (when, art, who, what, speech) => `<li class="panel"><p class="when">${when}</p>${art}`
    + `<p class="who"><b>${who}</b>, ${what}</p><p class="say">${escapeHtml(speech)}</p></li>`;
  return [
    `<section class="card comic"><h2>${COMIC_TITLE}</h2><ol class="panels">`,
    panel('Night', ROBOT, 'The Reproducer', 'a cheerful robot', `I wrote a test for #${best.issue}!`),
    panel('Later', HOODED, 'The Sceptic of Doom', 'a hooded figure with a lantern', `\u201c${best.sentence}\u201d`),
    panel('Morning', SLEEPY, 'The maintainer', 'sleepy, with coffee', `So, ${toClose} to close and ${toReview} to review?`),
    '</ol></section>',
  ];
}

/** The handover and the two tables as HTML; pr renders a PR as a link or 'none'. */
function htmlHandover(data, voiceNote, pr) {
  const h = handover(data);
  const closeNow = listOf(data.closeNow);
  const drafts = draftFixes(data);
  const BIG_CLASS = { already_fixed: 'fixed', still_broken: 'broken', no_answer: 'none' };
  const list = (items) => `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;
  const td = (label, html) => `<td data-label="${label}">${html}</td>`;
  const table = (heads, rows) => (rows.length
    ? `<table><thead><tr>${heads.map((x) => `<th>${x}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` : '<p>None tonight.</p>');
  const commit = (c) => `<code>${link(`${UPSTREAM_COMMIT}${c}`, shortCommit(c))}</code>`;
  return [
    '<section class="handover" aria-label="Handover">',
    `<p class="greet">${escapeHtml(h.greeting)}</p>`, `<p class="summary">${escapeHtml(h.summary)}</p>`,
    `<p class="about"><a href="${escapeHtml(h.about.url)}">${escapeHtml(h.about.text)}</a></p>`,
    ...(voiceNote ? [`<figure class="voice"><figcaption>${VOICE_LABEL}</figcaption><audio controls preload="none" src="${escapeHtml(voiceNote)}"></audio></figure>`] : []),
    `<div class="big">${h.big.map((b) => `<div class="stat ${BIG_CLASS[b.key]}"><b>${b.count}</b><span>${escapeHtml(b.label)}</span></div>`).join('')}</div>`,
    '<div class="cols">',
    `<section class="card needs"><h2>${HANDOVER_HEADINGS[0]}</h2>${list(h.needsYou.map((n) => `${n.target ? `<a href="#${n.target}">${escapeHtml(n.lead)}</a>` : escapeHtml(n.lead)}${escapeHtml(n.rest)}`))}</section>`,
    `<section class="card wrong"><h2>${HANDOVER_HEADINGS[1]}</h2>${list(h.wentWrong.map((w) => escapeHtml(w.text)))}</section>`,
    '</div>',
    `<section class="card crew"><h2>${HANDOVER_HEADINGS[2]}</h2>${list(h.crew.map((m) => `<b>${escapeHtml(m.name)}</b>, <i>${escapeHtml(m.title)}</i>: ${escapeHtml(m.text)}`))}</section>`,
    '</section>',
    ...comicPanels(bestLine(data), closeNow.length, drafts.length),
    '<div class="tables">',
    `<section id="close" class="card"><h2>${escapeHtml(closeHeading(closeNow.length))}</h2><p class="note">${CLOSE_NOTE}</p>`
      + `${table(['Issue', 'Title', 'Fixed in', 'Test PR'], closeNow.map((v) => `<tr>${td('Issue', link(v.url, `#${v.issue}`))}${td('Title', escapeHtml(v.title))}`
      + `${td('Fixed in', fixedIn(v, escapeHtml, commit))}${td('Test PR', pr(v.testPr))}</tr>`))}</section>`,
    `<section id="fixes" class="card"><h2>${escapeHtml(fixesHeading(drafts.length))}</h2><p class="note">${FIXES_NOTE}</p>`
      + `${table(['Issue', 'Title', 'Fix PR'], drafts.map((v) => `<tr>${td('Issue', link(v.url, `#${v.issue}`))}${td('Title', escapeHtml(v.title))}`
      + `${td('Fix PR', `${pr(v.fixPr)}${escapeHtml(fixFrom(v))}`)}</tr>`))}</section>`,
    '</div>',
  ];
}

/** One existing section, folded: a closed <details> whose summary holds its heading and its count. */
const fold = (title, n, body) => [`<details><summary><h2>${escapeHtml(title)}</h2><span class="n">${n}</span></summary>`, ...body, '</details>'];

/**
 * The same report as one self-contained HTML page for GitHub Pages (inline CSS with light and dark modes, no script,
 * no outside file but the optional voice note). Pure. Every text from a record (titles, reasons, replies) is
 * HTML-escaped; only https://github.com/ links become anchors (and the handover's in-page links '#close', '#fixes' and
 * '#human'). The page's <title> and its '<h1>' are both 'Still Broken? Morning report: <nightId>'.
 * Order: the <h1>; the handover (handover(data)): the greeting, the summary, and under it a line whose only link is
 * '<a href="<about.url>">How it works</a>'; with
 * voiceNote, under them, a <figure> whose <figcaption> is 'Listen to this report (voice by ElevenLabs)' and whose
 * <audio controls> has src = voiceNote; the three big numbers; 'Needs you' (the lead of a 'close' entry links to
 * '#close', of a 'fixes' entry to '#fixes', of a 'human' entry to '#human'), 'What went wrong' and 'The night crew', each
 * an <h2> and a list. Then, when the Sceptic has a best line (chosen as in handover's crew), a comic section whose <h2> is
 * 'The night in three panels, by Team Doom' and whose three panels' speech is HTML-escaped text (the drawings are inline
 * SVG): 'I wrote a test for #<issue>!', '\u201c<sentence>\u201d' (quoted exactly) and 'So, <closeNow.length> to close and
 * <draft fixes> to review?'; with no best line there is no comic. Then the two
 * tables, always shown (not folded), with the same headings, notes, columns and rows as renderMarkdown's: the section with
 * id="close" ('Already fixed: <n> you can close') and the one with id="fixes" ('Draft fixes: <n> to review'), each table
 * row a <tr> in a <tbody>. Then the intro, then renderMarkdown's sections in the same order and wording, each folded
 * into a closed <details> (no open attribute) whose <summary> holds the section's <h2> and its count: closeNow.length,
 * confirmed.length, needsHuman.length, duplicates.length, the numbers' rows, perIssue.length and the honesty lines.
 * The element with id="human" is inside the 'Needs a human look' <details>, after its <summary> (so a browser opens
 * the folded section when '#human' is followed); without that section there is no id="human" and no 'human' entry.
 * The draft fixes table's Fix PR cell is followed by ' (from <fixFrom>)' for a fix PR another night opened.
 * @param {{ data: object, words?: object|null, voiceNote?: string|null }} input  data and words as renderMarkdown.
 *   voiceNote: the audio file's name, next to the page (e.g. 'morning-2026-12-23.mp3'); null or missing: no player.
 * @returns {string} '<!doctype html>...'.
 * @throws {TypeError} as renderMarkdown; and when voiceNote is set but is not a plain file name (letters, digits, '.',
 *   '_' and '-', starting with a letter or digit) ending in .mp3, .ogg, .m4a or .wav.
 * @example renderHtml({ data, voiceNote: 'morning-2026-12-23.mp3' })  // → '<!doctype html>...<audio controls ... src="morning-2026-12-23.mp3">...'
 */
export function renderHtml(input) {
  const { data, words = null, voiceNote = null } = input ?? {};
  if (data === null || typeof data !== 'object' || !Array.isArray(data.perIssue)) throw new TypeError('data must be report data');
  if (voiceNote !== null && (typeof voiceNote !== 'string' || !VOICE_FILE.test(voiceNote))) throw new TypeError('voiceNote must be an audio file name');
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
    `<title>${escapeHtml(`${TITLE}: ${data.nightId}`)}</title>`,
    `<style>${CSS}</style>`,
    '</head>', '<body>', '<main>',
    `<h1>${escapeHtml(`${TITLE}: ${data.nightId}`)}</h1>`,
    ...htmlHandover(data, voiceNote, pr),
    '<section class="full" aria-label="The full report">', `<p>${escapeHtml(s.intro)}</p>`,
    ...fold(`Close these ${data.closeNow.length} issues now`, data.closeNow.length,
      data.closeNow.map((v) => issueCard(v, `Fails on ${escapeHtml(v.versions.reported)}, fixed in <strong>${escapeHtml(v.versions.fix ?? 'unknown')}</strong>`
        + `${v.commit ? ` by commit <code>${link(`${UPSTREAM_COMMIT}${v.commit}`, shortCommit(v.commit))}</code>` : ' (version level)'}${sameFix(v)}, zone ${escapeHtml(v.tz ?? 'UTC')}. Test PR: ${pr(v.testPr)}.`))),
    ...fold('Confirmed bugs', data.confirmed.length,
      data.confirmed.length ? data.confirmed.map((v) => issueCard(v, `Test PR: ${pr(v.testPr)}. Fix PR: ${pr(v.fixPr)}${escapeHtml(fixFrom(v))}.`)) : ['<p>None tonight.</p>']),
    ...(data.needsHuman?.length ? fold(NEEDS_HUMAN_HEADING, data.needsHuman.length, [`<p id="human">${NEEDS_HUMAN_NOTE}</p>`,
      `<ul>${data.needsHuman.map((v) => `<li>${link(v.url, `#${v.issue}`)} ${escapeHtml(v.title)}: ${escapeHtml(v.reason)}</li>`).join('')}</ul>`]) : []),
    ...(data.duplicates?.length ? fold('Duplicates', data.duplicates.length, data.duplicates.map((v) => issueCard(v, `Duplicate of ${escapeHtml(`#${v.duplicateOf}`)}.`))) : []),
    ...fold('The numbers', s.numbers.length, ['<table>', ...s.numbers.map(([k, n]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(n)}</td></tr>`), '</table>']),
    ...fold('Per issue', data.perIssue.length, ['<table>', '<tr><th>Issue</th><th>Verdict</th><th>Reported</th><th>Latest</th><th>Fix</th><th>Zone</th><th>Test PR</th><th>Gate</th></tr>',
      ...rows, '</table>']),
    ...fold('Honesty', s.honesty.length, [s.honesty.length ? `<ul>${s.honesty.map((h) => `<li>${escapeHtml(h)}</li>`).join('')}</ul>` : '<p>Nothing to report.</p>']),
    '</section>', '</main>', '</body>', '</html>', '',
  ].join('\n');
}
