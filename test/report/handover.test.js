// Black-box tests of handover and HANDOVER_HEADINGS (src/report/render.js), written from the contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HANDOVER_HEADINGS, handover } from '../../src/report/render.js';
import { MAX_FIX_ADDED_LINES } from '../../src/agents/fixer.js';
import { reportData } from '../../src/report/report_data.js';

const NIGHT = 'night-2026-12-21';
const SHA_A = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const SHA_B = 'ffeeddccbbaa99887766554433221100ffeeddcc';
const GREETING = 'Good morning. Here is what happened while you were asleep.';
const NOTHING_NEEDED = [{ key: 'nothing', lead: 'Nothing needs you this morning.', rest: '', target: null }];
const NOTHING_WRONG = [{ key: 'nothing', text: 'Nothing went wrong.' }];

const zeroCounts = { already_fixed: 0, still_broken: 0, duplicate: 0, could_not_reproduce: 0, no_verdict: 0 };

/** A perIssue view with only the fields the contract names. */
const view = (issue, over = {}) => ({
  issue, title: `Title ${issue}`, verdict: 'still_broken', reason: 'fails_today', commit: null,
  fixFrom: null, fixOutcome: null, fixReason: null, ...over,
});

/** A hand-built, perfect night: nothing went wrong and nothing needs the reader. */
const night = (over = {}) => ({
  nightId: NIGHT,
  startedAt: '2026-12-21T01:00:00Z',
  endedAt: '2026-12-21T07:27:00Z',
  finished: true,
  stopLine: 'all_done',
  hours: 6.45,
  issuesChecked: 114,
  verdictCounts: { ...zeroCounts },
  closeNow: [],
  confirmed: [],
  needsHuman: [],
  perIssue: [],
  fixes: { opened: 0, waiting: 0, rejected: 0, timedOut: 0 },
  rechecks: { from: [], checked: 0, resolved: 0, issues: [] },
  sonar: { testsGated: 0, rejectedTests: 0, timeouts: 0 },
  costs: { night: 29.42, dup: 0, fix: 0, bisect: 0, total: 29.42 },
  costUsd: 29.42,
  restarts: 0,
  honesty: { vetoes: [], gateTimeouts: [], notRun: [], failedWorkflows: [], unreadableLogLines: 0 },
  ...over,
});

const closeView = (issue, commit) => view(issue, { verdict: 'already_fixed', commit });
const entry = (list, key) => list.find((e) => e.key === key);
const keys = (list) => list.map((e) => e.key);
const wentWrongText = (data, key) => entry(handover(data).wentWrong, key)?.text;
const needs = (data, key) => entry(handover(data).needsYou, key);
const crew = (data, name) => handover(data).crew.find((c) => c.name === name);

/** Drafts: views with fixOutcome opened/updated or fixFrom, kept consistent with fixes.waiting. */
const withDrafts = (n, over = {}) => {
  const perIssue = Array.from({ length: n }, (_, i) => view(100 + i, { fixOutcome: i % 2 ? 'updated' : 'opened' }));
  return night({ perIssue, fixes: { opened: n, waiting: n, rejected: 0, timedOut: 0 }, ...over });
};

const countWords = (text) => text.split(/\s+/).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;

// ---------- the headings and the shape ----------

test('HANDOVER_HEADINGS are the three handover headings, in order', () => {
  assert.deepEqual(HANDOVER_HEADINGS, ['Needs you', 'What went wrong', 'The night crew']);
});

test('a perfect night: the greeting, the summary, nothing needs you and nothing went wrong', () => {
  const h = handover(night());
  assert.equal(h.greeting, GREETING);
  assert.equal(h.summary, '6 h 27 min, 114 old dayjs bug reports rechecked, $29.42 in total, no restarts.');
  assert.deepEqual(h.needsYou, NOTHING_NEEDED);
  assert.deepEqual(h.wentWrong, NOTHING_WRONG);
  assert.deepEqual(Object.keys(h).sort(), ['about', 'big', 'crew', 'greeting', 'needsYou', 'summary', 'wentWrong', 'words']);
});

test('about: always the How it works link, whatever the night', () => {
  const ABOUT = { text: 'How it works', url: 'https://github.com/Jaisheesh-2006/still-broken' };
  assert.deepEqual(handover(night()).about, ABOUT);
  assert.deepEqual(handover({ perIssue: [] }).about, ABOUT);
  assert.deepEqual(handover(withDrafts(2, { needsHuman: [view(3)], finished: false })).about, ABOUT);
});

test('the result is plain JSON and the data is not changed', () => {
  const data = withDrafts(2, { closeNow: [closeView(1, SHA_A), closeView(2, SHA_A)], needsHuman: [view(3)] });
  const before = structuredClone(data);
  const h = handover(data);
  assert.deepEqual(JSON.parse(JSON.stringify(h)), h);
  assert.deepEqual(data, before);
  assert.deepEqual(handover(data), h, 'pure: the same answer twice');
});

test('handover throws a TypeError without an object holding a perIssue array', () => {
  for (const bad of [null, undefined, 42, 'x', {}, { perIssue: 'x' }, { perIssue: {} }, []]) {
    assert.throws(() => handover(bad), TypeError, JSON.stringify(bad));
  }
});

test('missing counts count as 0 and missing lists as []', () => {
  const h = handover({ perIssue: [], finished: true });
  assert.equal(h.summary, '0 min, 0 old dayjs bug reports rechecked, $0.00 in total, no restarts.');
  assert.deepEqual(h.big.map((b) => b.count), [0, 0, 0]);
  assert.deepEqual(h.needsYou, NOTHING_NEEDED);
  assert.deepEqual(h.wentWrong, NOTHING_WRONG);
  assert.equal(h.crew[0].text, 'turned down no tests.');
  assert.equal(h.crew[1].text, 'no drafts waiting, none dropped.');
  assert.equal(h.crew[2].text, 'checked no tests, rejected none, none timed out.');
});

// ---------- the summary ----------

test('the night length: hours and minutes, whole hours, and minutes under an hour', () => {
  const at = (endedAt) => handover(night({ endedAt })).summary.split(',')[0];
  assert.equal(at('2026-12-21T07:27:00Z'), '6 h 27 min');
  assert.equal(at('2026-12-21T07:00:00Z'), '6 h');
  assert.equal(at('2026-12-21T01:45:00Z'), '45 min');
  assert.equal(at('2026-12-21T01:45:59Z'), '45 min', 'whole minutes, rounded down');
  assert.equal(at('2026-12-21T02:00:59Z'), '1 h');
  assert.equal(at('2026-12-21T01:00:00Z'), '0 min');
  assert.equal(at('2026-12-22T02:05:00Z'), '25 h 5 min');
});

test('the night length falls back to data.hours when a time is missing or unreadable', () => {
  const len = (over) => handover(night(over)).summary.split(',')[0];
  assert.equal(len({ endedAt: null, hours: 1.5 }), '1 h 30 min');
  assert.equal(len({ startedAt: undefined, hours: 0.5 }), '30 min');
  assert.equal(len({ startedAt: 'garbage', hours: 2 }), '2 h');
  assert.equal(len({ endedAt: 'not a time', hours: 0.0083 }), '0 min', '0.498 min rounds to 0');
  assert.equal(len({ endedAt: null, hours: 0.01 }), '1 min', '0.6 min rounds to 1');
  assert.equal(len({ endedAt: null, hours: undefined }), '0 min');
  assert.equal(len({ startedAt: null, endedAt: null, hours: null }), '0 min');
});

test('the summary: report(s), the total cost with its fallbacks, and the restarts', () => {
  const s = (over) => handover(night(over)).summary;
  assert.equal(s({ issuesChecked: 1 }), '6 h 27 min, 1 old dayjs bug report rechecked, $29.42 in total, no restarts.');
  assert.equal(s({ issuesChecked: 0 }), '6 h 27 min, 0 old dayjs bug reports rechecked, $29.42 in total, no restarts.');
  assert.equal(s({ costs: undefined, costUsd: 3.5 }), '6 h 27 min, 114 old dayjs bug reports rechecked, $3.50 in total, no restarts.');
  assert.equal(s({ costs: undefined, costUsd: undefined }), '6 h 27 min, 114 old dayjs bug reports rechecked, $0.00 in total, no restarts.');
  assert.equal(s({ costs: { total: 1.005 + 0.5 }, costUsd: 99 }).includes('$99'), false, 'costs.total wins over costUsd');
  assert.equal(s({ restarts: 1 }), '6 h 27 min, 114 old dayjs bug reports rechecked, $29.42 in total, 1 restart.');
  assert.equal(s({ restarts: 3 }), '6 h 27 min, 114 old dayjs bug reports rechecked, $29.42 in total, 3 restarts.');
});

// ---------- the big numbers ----------

test('big: always three, in order, no answer adds could_not_reproduce and no_verdict', () => {
  const h = handover(night({ verdictCounts: { already_fixed: 20, still_broken: 7, duplicate: 4, could_not_reproduce: 3, no_verdict: 2 } }));
  assert.deepEqual(h.big, [
    { key: 'already_fixed', label: 'already fixed', count: 20 },
    { key: 'still_broken', label: 'still broken', count: 7 },
    { key: 'no_answer', label: 'no answer', count: 5 },
  ]);
  assert.deepEqual(handover(night()).big.map((b) => b.count), [0, 0, 0], 'zeros are kept');
});

// ---------- needsYou ----------

test('needsYou close: one report, two reports, and the target', () => {
  assert.deepEqual(needs(night({ closeNow: [closeView(1, SHA_A)] }), 'close'), { key: 'close', lead: '1 report to close', rest: '.', target: 'close' });
  assert.deepEqual(needs(night({ closeNow: [closeView(1, SHA_A), closeView(2, SHA_B)] }), 'close'), { key: 'close', lead: '2 reports to close', rest: '.', target: 'close' });
});

test('needsYou close: k >= 2 entries sharing a commit names the commit', () => {
  const data = night({ closeNow: [closeView(1, SHA_A), closeView(2, SHA_B), closeView(3, SHA_B), closeView(4, null), closeView(5, SHA_B)] });
  assert.deepEqual(needs(data, 'close'), { key: 'close', lead: '5 reports to close', rest: ', 3 of them fixed by one old commit (ffeeddccbb).', target: 'close' });
});

test('needsYou close: a tie goes to the commit that appears first in closeNow', () => {
  const data = night({ closeNow: [closeView(1, SHA_B), closeView(2, SHA_A), closeView(3, SHA_A), closeView(4, SHA_B)] });
  assert.equal(needs(data, 'close').rest, ', 2 of them fixed by one old commit (ffeeddccbb).');
  const flipped = night({ closeNow: [closeView(1, SHA_A), closeView(2, SHA_B), closeView(3, SHA_B), closeView(4, SHA_A)] });
  assert.equal(needs(flipped, 'close').rest, ', 2 of them fixed by one old commit (a1b2c3d4e5).');
});

test('needsYou close: empty or missing commits never form a group', () => {
  const data = night({ closeNow: [closeView(1, null), closeView(2, null), closeView(3, ''), closeView(4, ''), closeView(5, undefined)] });
  assert.equal(needs(data, 'close').rest, '.');
  assert.equal(needs(night({ closeNow: [closeView(1, SHA_A), closeView(2, SHA_B)] }), 'close').rest, '.', 'k = 1');
});

test('needsYou fixes: draft fix and draft fixes, counted from opened, updated and fixFrom', () => {
  assert.deepEqual(needs(withDrafts(1), 'fixes'), { key: 'fixes', lead: '1 draft fix to review', rest: '.', target: 'fixes' });
  assert.deepEqual(needs(withDrafts(2), 'fixes'), { key: 'fixes', lead: '2 draft fixes to review', rest: '.', target: 'fixes' });
  const fromOtherNight = night({ perIssue: [view(7, { fixFrom: 'night-2026-12-20' })], fixes: { opened: 0, waiting: 1, rejected: 0, timedOut: 0 } });
  assert.equal(needs(fromOtherNight, 'fixes').lead, '1 draft fix to review');
});

test('needsYou fixes: dropped and timed-out fixes are not drafts', () => {
  const perIssue = [view(1, { fixOutcome: 'refused', fixReason: 'guard:config_file' }), view(2, { fixOutcome: 'gate_failed', fixReason: 'sonar_timeout' })];
  const data = night({ perIssue, fixes: { opened: 0, waiting: 0, rejected: 1, timedOut: 1 } });
  assert.equal(needs(data, 'fixes'), undefined);
});

test('needsYou mistaken: is for one report, are for several, target human', () => {
  assert.deepEqual(needs(night({ needsHuman: [view(1)] }), 'mistaken'), { key: 'mistaken', lead: '1 report the Sceptic thinks is mistaken', rest: '.', target: 'human' });
  assert.deepEqual(needs(night({ needsHuman: [view(1), view(2)] }), 'mistaken'), { key: 'mistaken', lead: '2 reports the Sceptic thinks are mistaken', rest: '.', target: 'human' });
});

test('needsYou: close, fixes, mistaken in that order; each left out at 0', () => {
  const all = withDrafts(2, { closeNow: [closeView(1, SHA_A)], needsHuman: [view(3)] });
  assert.deepEqual(keys(handover(all).needsYou), ['close', 'fixes', 'mistaken']);
  assert.deepEqual(keys(handover(withDrafts(1, { needsHuman: [view(3)] })).needsYou), ['fixes', 'mistaken']);
  assert.deepEqual(keys(handover(night({ closeNow: [closeView(1, SHA_A)], needsHuman: [view(3)] })).needsYou), ['close', 'mistaken']);
  assert.deepEqual(keys(handover(night({ needsHuman: [view(3)] })).needsYou), ['mistaken']);
  assert.ok(!keys(handover(all).needsYou).includes('nothing'));
});

test('needsYou with reportData\'s result: the commit group and fixes.waiting', () => {
  const line = (at, issue, step, result) => `${at}  ${issue === null ? '-' : `#${issue}`}  ${step}  ${result}  $0.0100`;
  const log = [
    line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
    ...[1, 2, 3, 4].map((n) => line('2026-12-21T01:30:00Z', n, 'judge', 'ok')),
    line('2026-12-21T02:00:00Z', null, 'night_stop', 'all_done'),
  ].join('\n');
  const rec = (issue, over) => ({
    issue, title: 't', verdict: null, reason: 'x', proofFile: null, tz: 'UTC', versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' },
    runs: [], commit: null, failingLine: null, duplicateOf: null, gate: null, costUsd: 0, updatedAt: '2026-12-21T02:00:00Z', ...over,
  });
  const data = reportData({
    nightId: NIGHT, logText: log, records: [
      rec(1, { verdict: 'already_fixed', commit: SHA_A }),
      rec(2, { verdict: 'already_fixed', commit: SHA_A }),
      rec(3, { verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'opened', pr: { number: 10, url: 'https://github.com/fork/dayjs/pull/10' } } } }),
      rec(4, { verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'refused', reason: 'guard:x', pr: null } } }),
    ],
  });
  const h = handover(data);
  assert.deepEqual(h.needsYou, [
    { key: 'close', lead: '2 reports to close', rest: ', 2 of them fixed by one old commit (a1b2c3d4e5).', target: 'close' },
    { key: 'fixes', lead: `${data.fixes.waiting} draft fix to review`, rest: '.', target: 'fixes' },
  ]);
  assert.equal(data.fixes.waiting, 1);
  assert.equal(h.summary, '1 h, 4 old dayjs bug reports rechecked, $0.06 in total, no restarts.');
  assert.deepEqual(entry(h.wentWrong, 'dropped'), { key: 'dropped', text: '1 fix dropped by our own checks: #4.' });
});

// ---------- wentWrong ----------

test('wentWrong no_answer: singular, plural, and the weak tests', () => {
  const counts = (cnr, nv) => ({ ...zeroCounts, could_not_reproduce: cnr, no_verdict: nv });
  assert.equal(wentWrongText(night({ verdictCounts: counts(1, 0) }), 'no_answer'), '1 report got no answer.');
  assert.equal(wentWrongText(night({ verdictCounts: counts(1, 1) }), 'no_answer'), '2 reports got no answer.');
  const perIssue = [
    view(1, { verdict: 'could_not_reproduce', reason: 'weak_test: the test passes on the reported version' }),
    view(2, { verdict: 'could_not_reproduce', reason: 'install_failed' }),
    view(3, { verdict: 'could_not_reproduce', reason: 'weak_test' }),
    view(4, { verdict: 'still_broken', reason: 'weak_test' }),
  ];
  assert.equal(wentWrongText(night({ perIssue, verdictCounts: counts(3, 0) }), 'no_answer'), '3 reports got no answer, 2 of them because the test was too weak.');
  assert.equal(wentWrongText(night({ perIssue: perIssue.slice(0, 1), verdictCounts: counts(1, 0) }), 'no_answer'), '1 report got no answer, 1 of them because the test was too weak.');
  assert.equal(wentWrongText(night(), 'no_answer'), undefined);
});

test('wentWrong rechecks: report(s) retried, r solved, none solved', () => {
  const rc = (checked, resolved) => night({ rechecks: { from: ['night-2026-12-20'], checked, resolved, issues: [] } });
  assert.equal(wentWrongText(rc(1, 1), 'rechecks'), 'We retried 1 report that earlier nights could not settle, and solved 1.');
  assert.equal(wentWrongText(rc(1, 0), 'rechecks'), 'We retried 1 report that earlier nights could not settle, and solved none.');
  assert.equal(wentWrongText(rc(3, 0), 'rechecks'), 'We retried 3 reports that earlier nights could not settle, and solved none.');
  assert.equal(wentWrongText(rc(3, 2), 'rechecks'), 'We retried 3 reports that earlier nights could not settle, and solved 2.');
  assert.equal(wentWrongText(rc(0, 0), 'rechecks'), undefined);
});

test('wentWrong dropped: each cause on its own', () => {
  const dropped = (...views) => wentWrongText(night({ perIssue: views }), 'dropped');
  assert.equal(dropped(view(5, { fixOutcome: 'refused', fixReason: 'guard:config_file' })), '1 fix dropped by our own checks: #5.');
  assert.equal(dropped(view(5, { fixOutcome: 'refused', fixReason: 'secrets' })), '1 fix dropped by our own checks: #5.');
  assert.equal(dropped(view(4, { fixOutcome: 'gate_failed', fixReason: 'ci_failed' })), '1 fix dropped by the CI: #4.');
  assert.equal(dropped(view(6, { fixOutcome: 'gate_failed', fixReason: 'sonar_gate_error' })), '1 fix dropped by SonarQube: #6.');
  assert.equal(
    dropped(view(6, { fixOutcome: 'gate_failed', fixReason: 'sonar_gate_error' }), view(8, { fixOutcome: 'gate_failed', fixReason: null })),
    '2 fixes dropped by SonarQube: #6 and #8.',
  );
});

test('wentWrong dropped: several causes, in the order each first appears', () => {
  const perIssue = [
    view(4, { fixOutcome: 'gate_failed', fixReason: 'ci_failed' }),
    view(5, { fixOutcome: 'refused', fixReason: 'guard:config_file' }),
    view(6, { fixOutcome: 'gate_failed', fixReason: 'sonar_gate_error' }),
    view(7, { fixOutcome: 'gate_failed', fixReason: 'ci_tests_failed' }),
    view(9, { fixOutcome: 'opened' }),
  ];
  assert.equal(wentWrongText(night({ perIssue }), 'dropped'), '4 fixes dropped: #4 and #7 by the CI; #5 by our own checks; #6 by SonarQube.');
});

test('wentWrong dropped: timeouts and drafts are not dropped', () => {
  const perIssue = [
    view(1, { fixOutcome: 'gate_failed', fixReason: 'sonar_timeout' }),
    view(2, { fixOutcome: 'gate_failed', fixReason: 'ci_timeout' }),
    view(3, { fixOutcome: 'opened' }),
    view(4, { fixOutcome: 'updated' }),
  ];
  assert.equal(wentWrongText(night({ perIssue, fixes: { waiting: 2 } }), 'dropped'), undefined);
});

test('wentWrong timeouts: gate timeouts first, each issue once, n counts every timeout', () => {
  const data = night({
    honesty: { vetoes: [], gateTimeouts: [{ issue: 1, attempt: 2 }, { issue: 1, attempt: 3 }] },
    perIssue: [view(2, { fixOutcome: 'gate_failed', fixReason: 'sonar_timeout' }), view(3, { fixOutcome: 'gate_failed', fixReason: 'ci_timeout' })],
  });
  assert.equal(wentWrongText(data, 'timeouts'), '4 gates timed out before judging: #1, #2 and #3.');
  const one = night({ honesty: { vetoes: [], gateTimeouts: [{ issue: 9, attempt: 1 }] } });
  assert.equal(wentWrongText(one, 'timeouts'), '1 gate timed out before judging: #9.');
  const fixOnly = night({ perIssue: [view(3, { fixOutcome: 'gate_failed', fixReason: 'ci_timeout' })] });
  assert.equal(wentWrongText(fixOnly, 'timeouts'), '1 gate timed out before judging: #3.');
  assert.equal(wentWrongText(night(), 'timeouts'), undefined);
});

test('wentWrong unfinished: each part only when it applies, in order', () => {
  const nulls = [view(7, { verdict: null }), view(8, { verdict: null })];
  const vc = { ...zeroCounts, no_verdict: 2 };
  assert.equal(wentWrongText(night({ finished: false }), 'unfinished'), 'Unfinished: the night did not finish.');
  assert.equal(wentWrongText(night({ finished: undefined }), 'unfinished'), 'Unfinished: the night did not finish.', 'finished is not true');
  assert.equal(wentWrongText(night({ perIssue: nulls, verdictCounts: vc }), 'unfinished'), 'Unfinished: #7 and #8 without a verdict.');
  assert.equal(wentWrongText(night({ stopLine: 'time_cap: 3 not started' }), 'unfinished'), 'Unfinished: 3 reports not started.');
  assert.equal(wentWrongText(night({ stopLine: 'budget: 1 not started' }), 'unfinished'), 'Unfinished: 1 report not started.');
  assert.equal(wentWrongText(night({ stopLine: 'time_cap: 0 not started' }), 'unfinished'), undefined);
  assert.equal(
    wentWrongText(night({ finished: false, perIssue: nulls, verdictCounts: vc, stopLine: 'time_cap: 12 not started' }), 'unfinished'),
    'Unfinished: the night did not finish; #7 and #8 without a verdict; 12 reports not started.',
  );
});

test('the issue lists: one, two, three, five, and more than five', () => {
  const unfinishedWith = (issues) => wentWrongText(night({ perIssue: issues.map((n) => view(n, { verdict: null })) }), 'unfinished');
  assert.equal(unfinishedWith([1]), 'Unfinished: #1 without a verdict.');
  assert.equal(unfinishedWith([1, 2, 3]), 'Unfinished: #1, #2 and #3 without a verdict.');
  assert.equal(unfinishedWith([1, 2, 3, 4, 5]), 'Unfinished: #1, #2, #3, #4 and #5 without a verdict.');
  assert.equal(unfinishedWith([1, 2, 3, 4, 5, 6]), 'Unfinished: #1, #2, #3, #4, #5 and 1 more without a verdict.');
  assert.equal(unfinishedWith([1, 2, 3, 4, 5, 6, 7]), 'Unfinished: #1, #2, #3, #4, #5 and 2 more without a verdict.');
});

test('wentWrong: the entries in contract order, and nothing when every count is 0', () => {
  const data = night({
    finished: false,
    verdictCounts: { ...zeroCounts, could_not_reproduce: 1 },
    rechecks: { checked: 1, resolved: 0 },
    perIssue: [view(4, { fixOutcome: 'gate_failed', fixReason: 'ci_failed' }), view(5, { fixOutcome: 'gate_failed', fixReason: 'sonar_timeout' })],
  });
  assert.deepEqual(keys(handover(data).wentWrong), ['no_answer', 'rechecks', 'dropped', 'timeouts', 'unfinished']);
  assert.deepEqual(handover(night()).wentWrong, NOTHING_WRONG);
});

// ---------- the crew ----------

test('crew: always three, in order, with their titles', () => {
  const c = handover(night()).crew;
  assert.deepEqual(c.map((x) => [x.name, x.title]), [
    ['Sceptic', 'professional pessimist'],
    ['Fixer', `optimist with a ${MAX_FIX_ADDED_LINES}-line limit`],
    ['SonarQube', 'the referee'],
  ]);
  assert.equal(MAX_FIX_ADDED_LINES, 40);
  assert.equal(c[1].title, 'optimist with a 40-line limit');
});

const vetoes = (...list) => night({ honesty: { vetoes: list.map(([issue, reason], i) => ({ issue, attempt: i + 1, reason })), gateTimeouts: [] } });

test('crew Sceptic: no vetoes, one veto, and the shortest first sentence quoted exactly', () => {
  assert.equal(crew(night(), 'Sceptic').text, 'turned down no tests.');
  assert.equal(crew(vetoes([3, 'The test is wrong. It checks nothing.']), 'Sceptic').text, 'turned down 1 test. Best line: \u201cThe test is wrong.\u201d (#3)');
  assert.equal(
    crew(vetoes([1, 'This asserts the wrong value entirely. More.'], [2, 'Too weak! Really.'], [3, 'Why? Because.']), 'Sceptic').text,
    'turned down 3 tests. Best line: \u201cWhy?\u201d (#3)',
  );
});

test('crew Sceptic: sceptic_failed crashes are ignored', () => {
  assert.equal(crew(vetoes([1, 'sceptic_failed: exit 1'], [2, 'sceptic_failed']), 'Sceptic').text, 'turned down no tests.');
  assert.equal(crew(vetoes([1, 'sceptic_failed.'], [2, 'The proof is circular. Yes.']), 'Sceptic').text, 'turned down 1 test. Best line: \u201cThe proof is circular.\u201d (#2)');
});

test('crew Sceptic: a tie goes to the earlier veto', () => {
  assert.equal(crew(vetoes([8, 'Nope. one'], [4, 'Nein. two'], [5, 'Nada. three']), 'Sceptic').text, 'turned down 3 tests. Best line: \u201cNope.\u201d (#8)');
});

test('crew Sceptic: a reason without an ending is its own first sentence; a stop inside a word does not end it', () => {
  assert.equal(crew(vetoes([1, 'the test asserts the wrong thing']), 'Sceptic').text, 'turned down 1 test. Best line: \u201cthe test asserts the wrong thing\u201d (#1)');
  assert.equal(crew(vetoes([1, 'v1.8.0 is fine. ok']), 'Sceptic').text, 'turned down 1 test. Best line: \u201cv1.8.0 is fine.\u201d (#1)');
  assert.equal(crew(vetoes([1, 'It ends here.']), 'Sceptic').text, 'turned down 1 test. Best line: \u201cIt ends here.\u201d (#1)');
});

test('crew Sceptic Best line: a cannot sentence beats a shorter one without it', () => {
  assert.equal(
    crew(vetoes([1, 'Too weak. More.'], [2, 'This test cannot fail on any version. Yes.']), 'Sceptic').text,
    'turned down 2 tests. Best line: \u201cThis test cannot fail on any version.\u201d (#2)',
  );
});

test('crew Sceptic Best line: can\'t with a straight or curly apostrophe, in any case', () => {
  assert.equal(
    crew(vetoes([1, 'Nope.'], [2, "It can't fail at all. Really."]), 'Sceptic').text,
    'turned down 2 tests. Best line: \u201cIt can\'t fail at all.\u201d (#2)',
  );
  assert.equal(
    crew(vetoes([1, 'Nope.'], [2, 'It can\u2019t fail at all. Really.']), 'Sceptic').text,
    'turned down 2 tests. Best line: \u201cIt can\u2019t fail at all.\u201d (#2)',
  );
  assert.equal(
    crew(vetoes([1, 'Nope.'], [2, 'CANNOT fail, this proof. Ok.']), 'Sceptic').text,
    'turned down 2 tests. Best line: \u201cCANNOT fail, this proof.\u201d (#2)',
  );
  assert.equal(
    crew(vetoes([1, 'Nope.'], [2, "Tests CAN'T lie here. Ok."]), 'Sceptic').text,
    'turned down 2 tests. Best line: \u201cTests CAN\'T lie here.\u201d (#2)',
  );
});

test('crew Sceptic Best line: the shortest among cannot sentences; only the first sentence counts', () => {
  assert.equal(
    crew(vetoes([1, 'Short. But it cannot fail.'], [2, 'It cannot ever fail here. X.'], [3, 'It cannot fail. X.']), 'Sceptic').text,
    'turned down 3 tests. Best line: \u201cIt cannot fail.\u201d (#3)',
    'veto 1\'s cannot is in its second sentence',
  );
});

test('crew Sceptic Best line: falls back to the shortest when none says cannot', () => {
  assert.equal(
    crew(vetoes([1, 'This is far too weak to prove anything.'], [2, 'Wrong value.']), 'Sceptic').text,
    'turned down 2 tests. Best line: \u201cWrong value.\u201d (#2)',
  );
});

test('crew Sceptic Best line: a tie between cannot sentences goes to the earlier veto', () => {
  assert.equal(
    crew(vetoes([7, 'Nope.'], [8, 'It cannot fail.'], [4, 'We cannot fail.']), 'Sceptic').text,
    'turned down 3 tests. Best line: \u201cIt cannot fail.\u201d (#8)',
  );
});

test('crew Sceptic Best line: a sceptic_failed reason with cannot is ignored', () => {
  assert.equal(
    crew(vetoes([1, 'sceptic_failed: cannot start.'], [2, 'This proof is very weak indeed. Yes.']), 'Sceptic').text,
    'turned down 1 test. Best line: \u201cThis proof is very weak indeed.\u201d (#2)',
  );
});

test('crew Fixer: drafts waiting and fixes dropped', () => {
  assert.equal(crew(night(), 'Fixer').text, 'no drafts waiting, none dropped.');
  const dropped = [view(1, { fixOutcome: 'refused' }), view(2, { fixOutcome: 'gate_failed', fixReason: 'ci_failed' })];
  assert.equal(crew(withDrafts(1, {}), 'Fixer').text, '1 draft waiting, none dropped.');
  const d1 = withDrafts(1);
  assert.equal(crew({ ...d1, perIssue: [...d1.perIssue, ...dropped] }, 'Fixer').text, '1 draft waiting, 2 dropped.');
  const d2 = withDrafts(2);
  assert.equal(crew({ ...d2, perIssue: [...d2.perIssue, dropped[0]] }, 'Fixer').text, '2 drafts waiting, 1 dropped.');
  assert.equal(crew(night({ perIssue: dropped }), 'Fixer').text, 'no drafts waiting, 2 dropped.');
});

test('crew SonarQube: tests checked, rejected and timed out', () => {
  const s = (testsGated, rejectedTests, timeouts) => crew(night({ sonar: { testsGated, rejectedTests, timeouts } }), 'SonarQube').text;
  assert.equal(s(0, 0, 0), 'checked no tests, rejected none, none timed out.');
  assert.equal(s(1, 1, 2), 'checked 1 test, rejected 1, 2 timed out.');
  assert.equal(s(12, 0, 0), 'checked 12 tests, rejected none, none timed out.');
});

// ---------- words ----------

test('words counts the tokens with a letter or digit over every handover text', () => {
  const data = withDrafts(2, {
    closeNow: [closeView(1, SHA_A), closeView(2, SHA_A)],
    needsHuman: [view(3)],
    finished: false,
    honesty: { vetoes: [{ issue: 3, attempt: 1, reason: 'No. It is fine \u2014 really.' }], gateTimeouts: [{ issue: 9, attempt: 1 }] },
    sonar: { testsGated: 3, rejectedTests: 1, timeouts: 1 },
  });
  const h = handover(data);
  const texts = [
    h.greeting, h.summary, h.about.text, ...h.big.map((b) => `${b.count} ${b.label}`), ...HANDOVER_HEADINGS,
    ...h.needsYou.map((n) => n.lead + n.rest), ...h.wentWrong.map((w) => w.text), ...h.crew.map((c) => `${c.name}, ${c.title}: ${c.text}`),
  ];
  assert.equal(h.words, texts.reduce((sum, t) => sum + countWords(t), 0));
  assert.ok(Number.isInteger(h.words));
});

test('words: the greeting alone is 10 words, and a perfect night adds up by hand', () => {
  const h = handover(night());
  assert.equal(countWords(GREETING), 10);
  // greeting 10; summary '6 h 27 min, 114 old dayjs bug reports rechecked, $29.42 in total, no restarts.' 15 ('$29.42' holds digits);
  // about 'How it works' 3;
  // big '0 already fixed' 3 + '0 still broken' 3 + '0 no answer' 3; headings 2 + 3 + 3; 'Nothing needs you this morning.' 5;
  // 'Nothing went wrong.' 3; 'Sceptic, professional pessimist: turned down no tests.' 7;
  // 'Fixer, optimist with a 40-line limit: no drafts waiting, none dropped.' 11;
  // 'SonarQube, the referee: checked no tests, rejected none, none timed out.' 11.
  assert.equal(h.words, 10 + 15 + 3 + 9 + 8 + 5 + 3 + 7 + 11 + 11);
});
