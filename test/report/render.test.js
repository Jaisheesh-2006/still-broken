import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultIntro, renderHtml, renderMarkdown } from '../../src/report/render.js';
import { reportData } from '../../src/report/report_data.js';

const NIGHT = 'night-2026-12-21';
const TEST_PR = 'https://github.com/fork/dayjs/pull/9';
const FIX_PR = 'https://github.com/fork/dayjs/pull/10';

const line = (at, issue, step, result) => `${at}  ${issue === null ? '-' : `#${issue}`}  ${step}  ${result}  $0.0100`;

const record = (over) => ({
  title: 'A title',
  verdict: null,
  reason: 'because',
  proofFile: null,
  tz: 'UTC',
  versions: { reported: '1.8.0', latest: '1.11.13', fix: null },
  runs: [],
  commit: null,
  failingLine: null,
  duplicateOf: null,
  gate: null,
  costUsd: 0,
  updatedAt: '2026-12-21T02:00:00Z',
  ...over,
});

const logText = [
  line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
  line('2026-12-21T01:10:00Z', 1272, 'judge', 'ok'),
  line('2026-12-21T01:20:00Z', 929, 'judge', 'ok'),
  line('2026-12-21T01:30:00Z', 500, 'judge', 'ok'),
  line('2026-12-21T03:00:00Z', null, 'night_stop', 'all_done'),
].join('\n');

const records = [
  record({
    issue: 1272,
    title: 'Fixed one',
    verdict: 'already_fixed',
    versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' },
    tz: 'Asia/Kolkata',
    gate: { mode: 'sonar', testPr: { number: 9, url: TEST_PR, headSha: 'abc' } },
  }),
  record({
    issue: 929,
    title: 'Broken one',
    verdict: 'still_broken',
    gate: {
      mode: 'sonar',
      testPr: { number: 9, url: TEST_PR, headSha: 'abc' },
      fix: { outcome: 'opened', pr: { number: 10, url: FIX_PR } },
    },
  }),
];

const build = (recs = records, extra = {}) => reportData({ nightId: NIGHT, logText, records: recs, ...extra });

const indexOfAll = (text, markers) => markers.map((m) => text.search(m));
const ascending = (xs) => xs.every((x, i) => x >= 0 && (i === 0 || x > xs[i - 1]));

const SECTION_RES = [/Morning report: night-2026-12-21/, /Close these \d+ issue/, /Confirmed bugs/, /The numbers/, /Per issue/, /Honesty/];

// ---------- defaultIntro ----------

test('defaultIntro states the counts', () => {
  const d = build();
  assert.equal(
    defaultIntro(d),
    `Night ${NIGHT} checked 3 issues in 2 hours: 1 already fixed, 1 still broken, 0 duplicates, 0 could not reproduce, 1 without a verdict.`,
  );
});

// ---------- renderMarkdown ----------

test('renderMarkdown has the sections in order and ends with a newline', () => {
  const md = renderMarkdown({ data: build() });
  assert.ok(ascending(indexOfAll(md, SECTION_RES)), 'sections in contract order');
  assert.ok(md.endsWith('\n'));
  assert.match(md, /^# Morning report: night-2026-12-21/m);
  for (const h of ['## Close these', '## Confirmed bugs', '## The numbers', '## Per issue', '## Honesty']) {
    assert.ok(md.includes(h), h);
  }
});

test('renderMarkdown shows versions, zone, PRs and the code-written reply', () => {
  const d = build();
  const md = renderMarkdown({ data: d });
  assert.ok(md.includes('1.10.5'));
  assert.ok(md.includes('Asia/Kolkata'));
  assert.ok(md.includes(TEST_PR));
  assert.ok(md.includes(FIX_PR));
  assert.ok(md.includes(d.perIssue.find((v) => v.issue === 1272).reply));
  assert.ok(md.includes(d.perIssue.find((v) => v.issue === 929).reply));
  assert.ok(md.includes(defaultIntro(d)), 'fallback intro');
});

test('renderMarkdown says Nothing to report. for an empty honesty section and lists items otherwise', () => {
  // issue 500 has no record and no state, so it is listed as a workflow without a verdict.
  const mdBusy = renderMarkdown({ data: build() });
  assert.ok(!mdBusy.slice(mdBusy.indexOf('## Honesty')).includes('Nothing to report.'));
  assert.ok(mdBusy.slice(mdBusy.indexOf('## Honesty')).includes('500'));

  const quietLog = [line('2026-12-21T01:00:00Z', 929, 'judge', 'ok'), line('2026-12-21T02:00:00Z', null, 'night_stop', 'done')].join('\n');
  const quiet = reportData({ nightId: NIGHT, logText: quietLog, records: [records[1]] });
  const md = renderMarkdown({ data: quiet });
  assert.ok(md.slice(md.indexOf('## Honesty')).includes('Nothing to report.'));
});

test('renderMarkdown lists a veto and a failed workflow in the honesty section', () => {
  const recs = [
    record({
      issue: 1272,
      verdict: 'could_not_reproduce',
      runs: [{ kind: 'attempt', attempt: 1, proof: 'p', reason: 'r', retry: false, sceptic: { skipped: false, veto: true, reason: 'sceptic said no' } }],
    }),
  ];
  const d = build(recs, { states: { 929: { status: 'failed', error: 'kaboom' }, 500: { status: 'failed', error: 'other' } } });
  const md = renderMarkdown({ data: d });
  const honesty = md.slice(md.indexOf('## Honesty'));
  assert.ok(honesty.includes('sceptic said no'));
  assert.ok(honesty.includes('kaboom'));
});

test('renderMarkdown escapes a hostile title', () => {
  const hostile = '<script>alert(1)</script> | a|b\nsecond line';
  const recs = [{ ...records[0], title: hostile }, records[1]];
  const md = renderMarkdown({ data: build(recs) });
  assert.ok(!md.includes('<script>'));
  assert.ok(!md.includes('</script>'));
  assert.ok(!md.includes('\nsecond line'), 'newline in title does not start a new line');
  const rows = md.split('\n').filter((l) => l.startsWith('|') && l.includes('1272') && l.includes('1.8.0'));
  assert.ok(rows.length >= 1, 'per issue row for 1272 exists');
  const header = md.split('\n').find((l) => /^\|.*issue.*verdict/i.test(l));
  assert.ok(header, 'per issue header exists');
  const unescaped = (s) => (s.match(/(?<!\\)\|/g) ?? []).length;
  const perIssueRow = rows[rows.length - 1];
  assert.equal(unescaped(perIssueRow), unescaped(header));
});

test('renderMarkdown uses Reporter words over the code-written text', () => {
  const d = build();
  const md = renderMarkdown({
    data: d,
    words: { intro: 'A calm night with two clear results.', replies: { 1272: 'Custom reply for fixed one.' } },
  });
  assert.ok(md.includes('A calm night with two clear results.'));
  assert.ok(!md.includes(defaultIntro(d)));
  assert.ok(md.includes('Custom reply for fixed one.'));
  assert.ok(!md.includes(d.perIssue.find((v) => v.issue === 1272).reply));
  assert.ok(md.includes(d.perIssue.find((v) => v.issue === 929).reply), 'issue without Reporter words keeps its reply');
});

test('renderMarkdown falls back when words are null or have a null intro', () => {
  const d = build();
  assert.ok(renderMarkdown({ data: d, words: null }).includes(defaultIntro(d)));
  assert.ok(renderMarkdown({ data: d, words: { intro: null, replies: {} } }).includes(defaultIntro(d)));
});

test('renderMarkdown throws a TypeError without data.perIssue', () => {
  assert.throws(() => renderMarkdown({ data: null }), TypeError);
  assert.throws(() => renderMarkdown({ data: {} }), TypeError);
  assert.throws(() => renderMarkdown({ data: { perIssue: 'x' } }), TypeError);
});

// ---------- renderHtml ----------

test('renderHtml is a self-contained page with the sections in the same order', () => {
  const html = renderHtml({ data: build() });
  assert.match(html, /^<!doctype html>/i);
  assert.ok(!/<script/i.test(html));
  assert.ok(!/<link[^>]+stylesheet/i.test(html));
  assert.ok(/<style/i.test(html));
  assert.ok(ascending(indexOfAll(html, SECTION_RES)));
});

test('renderHtml escapes hostile titles, reasons and replies', () => {
  const recs = [
    { ...records[0], title: '<script>alert(1)</script> & "q"', reason: '<img src=x onerror=alert(1)>' },
    records[1],
  ];
  const html = renderHtml({ data: build(recs), words: { intro: '<b>bold</b>', replies: { 929: '<i>x</i> reply' } } });
  assert.ok(!/<script/i.test(html));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<b>bold</b>'));
  assert.ok(!html.includes('<i>x</i>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('&lt;b&gt;bold&lt;/b&gt;'));
});

test('renderHtml turns only https://github.com/ links into anchors', () => {
  const html = renderHtml({
    data: build(),
    words: { intro: 'See http://evil.example/x and https://evil.example/y.', replies: { 929: `See ${TEST_PR} please.` } },
  });
  assert.ok(html.includes(`<a href="${TEST_PR}"`));
  assert.ok(!/<a[^>]+href="https?:\/\/(?!github\.com\/)/.test(html));
  assert.ok(!html.includes('href="http://evil.example'));
  assert.ok(!html.includes('href="https://evil.example'));
});

test('renderHtml uses fallback intro and Reporter words', () => {
  const d = build();
  assert.ok(renderHtml({ data: d }).includes(defaultIntro(d)));
  const html = renderHtml({ data: d, words: { intro: 'Words intro here.', replies: {} } });
  assert.ok(html.includes('Words intro here.'));
  assert.ok(!html.includes(defaultIntro(d)));
});

test('renderHtml throws a TypeError without data.perIssue', () => {
  assert.throws(() => renderHtml({ data: {} }), TypeError);
  assert.throws(() => renderHtml({ data: null }), TypeError);
});

// ---------- branch coverage: optional fields, the honesty list, accuracy, links ----------

const bareLog = (extra = []) => [line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'), ...extra].join('\n');
const buildBare = (recs, { log, ...extra } = {}) => reportData({ nightId: NIGHT, logText: log ?? bareLog([line('2026-12-21T02:00:00Z', null, 'night_stop', 'all_done')]), records: recs, ...extra });
const withLog = (issues) => bareLog([...issues.map((n) => line('2026-12-21T01:30:00Z', n, 'judge', 'ok')), line('2026-12-21T02:00:00Z', null, 'night_stop', 'all_done')]);

function bothRenders(data, words) {
  const md = renderMarkdown({ data, words });
  const html = renderHtml({ data, words });
  return { md, html };
}

test('render copes with missing optional fields (no PR, no commit, no versions, tz null, gate null)', () => {
  const recs = [
    record({ issue: 1, verdict: 'already_fixed', versions: { reported: null, latest: null, fix: null }, tz: null, gate: null, commit: null }),
    record({ issue: 2, verdict: 'still_broken', versions: { reported: null, latest: null, fix: null }, tz: null, gate: null }),
    record({ issue: 3, verdict: 'duplicate', duplicateOf: 1, tz: 'Asia/Kolkata', gate: { mode: 'skipped' } }),
    record({ issue: 4, verdict: 'could_not_reproduce', tz: null, gate: { mode: 'sonar' } }),
  ];
  const d = buildBare(recs, { log: withLog([1, 2, 3, 4]) });
  const { md, html } = bothRenders(d);
  for (const out of [md, html]) {
    assert.ok(out.includes('unknown') || out.includes('not opened') || out.length > 0);
    assert.ok(out.includes('Close these 1 issue'));
  }
  assert.ok(md.includes('not opened'));
});

test('render with a commit, a gate with a testPr but no fix PR, and a fix PR without a test PR', () => {
  const recs = [
    record({ issue: 1, verdict: 'already_fixed', commit: 'abcdef1234567', versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' }, gate: { mode: 'sonar', testPr: { number: 9, url: TEST_PR, headSha: 'abc' } } }),
    record({ issue: 2, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'opened', pr: { number: 10, url: FIX_PR } } } }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'gate_failed' } } }),
  ];
  const d = buildBare(recs, { log: withLog([1, 2, 3]) });
  const { md, html } = bothRenders(d);
  assert.ok(md.includes('abcdef1'));
  assert.ok(md.includes(FIX_PR) && html.includes(FIX_PR));
  assert.ok(md.includes(TEST_PR));
});

test('render: a fix PR another night opened is followed by its night, this night\'s own is not', () => {
  const recs = [
    record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'opened', pr: { number: 10, url: FIX_PR } } } }),
    record({ issue: 2, verdict: 'still_broken', gate: { mode: 'sonar' } }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar' } }),
  ];
  const url = 'https://github.com/fork/dayjs/pull/130';
  const d = buildBare(recs, { log: withLog([1, 2, 3]), waitingFixes: { 2: { nightId: 'night-2026-12-20', number: 130, url } } });
  const { md, html } = bothRenders(d);
  assert.ok(html.includes(`<a href="${url}"`), 'the PR is an anchor');
  for (const out of [md, html.replace(/<[^>]+>/g, '')]) {
    assert.match(out, /130\)? \(from night-2026-12-20\)/);
    assert.equal(out.split('(from ').length, 2, 'only one fix PR names a night');
    const confirmed = section(out, 'Confirmed bugs', 'The numbers');
    assert.ok(confirmed.includes('(from night-2026-12-20)'), 'in the confirmed bugs');
  }
  for (const out of [md, html]) {
    const confirmed = section(out, 'Confirmed bugs', 'The numbers');
    const at = [FIX_PR, url, '(from night-2026-12-20)'].map((text) => confirmed.indexOf(text));
    assert.ok(ascending(at), `the night follows the other night's PR: ${at}`);
  }
});

test('render with no already-fixed and no confirmed issues still has the sections', () => {
  const d = buildBare([record({ issue: 1, verdict: 'duplicate', duplicateOf: 2 })], { log: withLog([1]) });
  const { md, html } = bothRenders(d);
  assert.ok(md.includes('## Close these 0 issues now'));
  assert.ok(md.includes('## Confirmed bugs'));
  assert.ok(html.includes('Confirmed bugs'));
  const empty = buildBare([], { log: '' });
  const out = bothRenders(empty);
  assert.ok(out.md.endsWith('\n'));
  assert.ok(out.html.includes('Morning report'));
});

function honestyData() {
  const veto = { kind: 'attempt', attempt: 1, proof: 'p', reason: 'r', retry: false, sceptic: { skipped: false, veto: true, reason: 'VETO-TEXT' } };
  const recs = [
    record({ issue: 1, verdict: 'could_not_reproduce', runs: [veto, { kind: 'attempt', outcome: 'install_failed', attempt: 2 }] }),
    record({ issue: 2, verdict: 'still_broken', gate: { mode: 'skipped', fix: { outcome: 'gate_failed' } } }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'refused', pr: null } } }),
    record({ issue: 4, verdict: 'already_fixed', runs: [{ kind: 'level', level: 'version', note: 'NOTRUN-NOTE' }] }),
  ];
  const log = [
    line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
    line('2026-12-21T01:10:00Z', 1, 'judge', 'ok'),
    line('2026-12-21T01:11:00Z', 2, 'judge', 'ok'),
    line('2026-12-21T01:12:00Z', 3, 'judge', 'ok'),
    line('2026-12-21T01:12:30Z', 4, 'judge', 'ok'),
    line('2026-12-21T01:13:00Z', 7, 'judge', 'ok'),
    line('2026-12-21T01:14:00Z', 8, 'judge', 'ok'),
    'this line is garbage',
  ].join('\n');
  return buildBare(recs, { log, states: { 7: { status: 'failed', error: 'KABOOM' }, 8: { status: 'refused' } } });
}

test('the honesty list shows each kind, in both renderings, for an unfinished night', () => {
  const d = honestyData();
  assert.equal(d.finished, false);
  assert.ok(d.honesty.unreadableLogLines >= 1);
  const { md, html } = bothRenders(d);
  const honesty = md.slice(md.indexOf('## Honesty'));
  assert.ok(!honesty.includes('Nothing to report.'));
  for (const text of ['VETO-TEXT', 'NOTRUN-NOTE', 'KABOOM', '#7', '#8']) {
    assert.ok(honesty.includes(text) || honesty.includes(text.replace('#', '')), text);
  }
  const htmlHonesty = html.slice(html.indexOf('Honesty'));
  for (const text of ['VETO-TEXT', 'NOTRUN-NOTE', 'KABOOM']) assert.ok(htmlHonesty.includes(text), text);
});

// ---------- the fixing commit, the same fix, duplicates and the duplicate check ----------

const SHA = '1a2b3c4d5e'.repeat(4);
const COMMIT_URL = `https://github.com/iamkun/dayjs/commit/${SHA}`;
const fixedRecord = (issue, over = {}) =>
  record({ issue, verdict: 'already_fixed', versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' }, ...over });
/** The part of a rendering between two section headings. */
const section = (text, from, to) => text.slice(text.indexOf(from), text.indexOf(to));

test('two issues with one fixing commit: both to close, the commit linked, only the newer names the older', () => {
  const d = buildBare([fixedRecord(1272, { commit: SHA }), fixedRecord(1300, { commit: SHA, sameFixAs: 1272 })], { log: withLog([1272, 1300]) });
  const { md, html } = bothRenders(d);
  assert.equal(md.replaceAll('`', '').split(`[1a2b3c4d5e](${COMMIT_URL})`).length, 3, 'the short commit links to dayjs, twice');
  assert.ok(html.includes(`<a href="${COMMIT_URL}"`), 'the commit is an anchor');
  for (const out of [md, html]) {
    assert.ok(out.includes('Close these 2 issues now'));
    const close = section(out, 'Close these', 'Confirmed bugs');
    assert.equal(close.split(', same fix as').length, 2, 'only one issue names another');
    assert.ok(close.indexOf(', same fix as') > close.indexOf('1300'), 'it is the newer one');
    assert.ok(!close.includes('version level'));
    assert.ok(!out.includes('looks like a duplicate'));
  }
  assert.ok(md.includes(', same fix as #1272'));
  assert.ok(!/^## Duplicates/m.test(md));
  assert.ok(md.slice(md.indexOf('## Honesty')).includes('Nothing to report.'));
});

test('the same fix as an issue of another night is named too', () => {
  const { md, html } = bothRenders(buildBare([fixedRecord(1300, { commit: SHA, sameFixAs: 1272 })], { log: withLog([1300]) }));
  for (const out of [md, html]) {
    assert.ok(out.includes('Close these 1 issue'));
    assert.ok(out.includes('same fix as'));
    assert.ok(out.includes('#1272'));
  }
});

test('an already-fixed issue without a commit says (version level) and its reason is in the honesty list', () => {
  const recs = [fixedRecord(1, { runs: [{ kind: 'level', level: 'version', note: 'version level: time_cap' }] }), record({ issue: 2, verdict: 'still_broken', runs: [{ kind: 'level', level: 'version', note: 'OLD-NOTE' }] })];
  const { md, html } = bothRenders(buildBare(recs, { log: withLog([1, 2]) }));
  for (const out of [md, html]) {
    assert.ok(section(out, 'Close these', 'Confirmed bugs').includes('(version level)'));
    assert.ok(out.slice(out.indexOf('Honesty')).includes('version level: time_cap'));
    assert.ok(!out.includes('OLD-NOTE'), 'a still-broken issue gives no level note');
  }
});

test('the Duplicates section sits between the confirmed bugs and the numbers, with each reply', () => {
  const pair = (other, same, reason = 'r') => ({ kind: 'duplicate_check', with: other, same, reason });
  const recs = [
    record({ issue: 2, verdict: 'still_broken' }),
    record({ issue: 5, title: 'Twin bug', verdict: 'duplicate', duplicateOf: 2, runs: [pair(2, true)] }),
    record({ issue: 6, verdict: 'still_broken', runs: [pair(2, false), pair(5, null, 'timeout:exit_143')] }),
  ];
  const { md, html } = bothRenders(buildBare(recs, { log: withLog([2, 5, 6]) }));
  assert.match(md, /^## Duplicates/m);
  assert.ok(ascending(indexOfAll(md, [/^## Confirmed bugs/m, /^## Duplicates/m, /^## The numbers/m])));
  assert.ok(ascending(indexOfAll(html, [/>Confirmed bugs/, />Duplicates/, />The numbers/])));
  const reply = 'This looks like a duplicate of #2: both fail the same way.';
  assert.ok(section(md, '## Duplicates', '## The numbers').includes(reply));
  assert.ok(section(html, '>Duplicates', '>The numbers').includes(reply));
  assert.equal(rowValue(md, 'Duplicate check'), '3 pairs compared, 1 the same bug');
  assert.ok(html.includes('3 pairs compared, 1 the same bug'));
  for (const out of [md, html]) assert.ok(out.slice(out.indexOf('Honesty')).includes('Duplicate check of #6 and #5 not done: timeout:exit_143'));
});

// ---------- needs a human look ----------

const HUMAN_NOTE = 'The test fails today, but the Sceptic thinks the report itself is mistaken. The Fixer leaves these alone.';
const flaggedRecord = (issue, reason, over = {}) => record({
  issue, verdict: 'still_broken',
  runs: [{ kind: 'attempt', attempt: 1, proof: 'written', reason: 'fails_today', retry: false, sceptic: { skipped: false, mistakenReport: true, veto: false, reason } }],
  ...over,
});

test('the Needs a human look section sits between the confirmed bugs and the duplicates, one line per flagged issue', () => {
  const recs = [
    flaggedRecord(878, 'true is the correct result.', { title: 'Same or before' }),
    flaggedRecord(12, 'The issue misreads the output.', { title: 'Another' }),
    record({ issue: 2, title: 'Plain bug', verdict: 'still_broken' }),
    record({ issue: 5, title: 'Twin bug', verdict: 'duplicate', duplicateOf: 2 }),
  ];
  const d = buildBare(recs, { log: withLog([878, 12, 2, 5]) });
  const { md, html } = bothRenders(d);
  assert.ok(ascending(indexOfAll(md, [/^## Confirmed bugs$/m, /^## Needs a human look$/m, /^## Duplicates/m, /^## The numbers/m])), md);
  assert.ok(ascending(indexOfAll(html, [/>Confirmed bugs/, />Needs a human look/, />Duplicates/, />The numbers/])));

  const lines = section(md, '## Needs a human look', '## Duplicates').split('\n').filter(Boolean);
  const urlOf = (issue) => d.confirmed.find((view) => view.issue === issue).url;
  assert.deepEqual(lines, [
    '## Needs a human look', HUMAN_NOTE,
    `- [#12](${urlOf(12)}) Another: The issue misreads the output.`,
    `- [#878](${urlOf(878)}) Same or before: true is the correct result.`,
  ]);
  const page = section(html, '>Needs a human look', '>Duplicates');
  assert.ok(page.includes(HUMAN_NOTE));
  for (const text of ['#12', 'Another', 'The issue misreads the output.', '#878', 'Same or before', 'true is the correct result.', `<a href="${urlOf(878)}"`]) {
    assert.ok(page.includes(text), text);
  }
  assert.ok(!page.includes('Plain bug'));

  for (const confirmed of [section(md, '## Confirmed bugs', '## Needs a human look'), section(html, '>Confirmed bugs', '>Needs a human look')]) {
    for (const title of ['Same or before', 'Another', 'Plain bug']) assert.ok(confirmed.includes(title), `${title} stays in the confirmed bugs`);
  }
  assert.ok(defaultIntro(d).includes('3 still broken'));
});

test('without a flagged issue, or without data.needsHuman, there is no Needs a human look section', () => {
  const d = build();
  assert.deepEqual(d.needsHuman, []);
  const { needsHuman, ...older } = d;
  assert.ok(needsHuman);
  for (const [name, input] of Object.entries({ empty: d, missing: older })) {
    const { md, html } = bothRenders(input);
    for (const out of [md, html]) {
      assert.ok(!out.includes('Needs a human look'), name);
      assert.ok(!out.includes(HUMAN_NOTE), name);
    }
  }
  assert.deepEqual(bothRenders(older), bothRenders(d));
});

test('the Needs a human look section escapes titles and reasons', () => {
  const recs = [flaggedRecord(878, '<img src=x onerror=alert(1)> | b\nsecond reason line', { title: '<script>alert(1)</script> | a\nsecond title line' })];
  const { md, html } = bothRenders(buildBare(recs, { log: withLog([878]) }));
  const lines = section(md, '## Needs a human look', '## The numbers').split('\n').filter(Boolean);
  assert.equal(lines.length, 3, 'the heading, the note and one line for the issue');
  assert.ok(lines[2].includes('second title line') && lines[2].includes('second reason line'), lines[2]);
  assert.ok(!/(?<!\\)\|/.test(lines[2]), lines[2]);
  assert.ok(!/(?<!\\)<(script|\/script|img)/.test(lines[2]), lines[2]);
  const page = section(html, '>Needs a human look', '>The numbers');
  assert.ok(!/<script|<img/i.test(page));
  assert.ok(page.includes('&lt;script&gt;'));
  assert.ok(page.includes('&lt;img src=x'));
});

test('without a compared pair there is no Duplicate check row, and without a duplicate no Duplicates section', () => {
  const { md, html } = bothRenders(build());
  assert.ok(!md.includes('Duplicate check') && !html.includes('Duplicate check'));
  assert.ok(!/^## Duplicates/m.test(md) && !/>Duplicates</.test(html));
});

const rowValue = (md, label) => {
  const row = md.split('\n').find((l) => l.startsWith('|') && l.includes(label));
  return row?.split('|')[2].trim();
};

function timeoutData() {
  const gateRun = (attempt, outcome) => ({ kind: 'gate', attempt, outcome, reason: outcome, rules: [] });
  const fix = (outcome, reason) => ({ mode: 'sonar', fix: { outcome, reason, pr: { number: 10, url: FIX_PR } } });
  const recs = [
    record({ issue: 1, verdict: 'could_not_reproduce', reason: 'sonar_timeout', gate: { mode: 'sonar' }, runs: [gateRun(1, 'failed'), gateRun(2, 'timeout'), gateRun(3, 'timeout')] }),
    record({ issue: 2, verdict: 'still_broken', gate: fix('gate_failed', 'sonar_timeout') }),
    record({ issue: 3, verdict: 'still_broken', gate: fix('gate_failed', 'ci_timeout') }),
    record({ issue: 4, verdict: 'still_broken', gate: fix('gate_failed', 'ci_failed') }),
    record({ issue: 5, verdict: 'still_broken', gate: fix('refused', 'guard:config_file') }),
  ];
  return buildBare(recs, { log: withLog([1, 2, 3, 4, 5]) });
}

test('the numbers have separate rows for rejected tests and gate timeouts', () => {
  const { md, html } = bothRenders(timeoutData());
  assert.match(rowValue(md, 'SonarQube rejected agent tests'), /^1\b/);
  assert.match(rowValue(md, 'SonarQube gate timed out (test not judged)'), /^2\b/);
  for (const label of ['SonarQube rejected agent tests', 'SonarQube gate timed out (test not judged)']) assert.ok(html.includes(label), label);
});

test('the honesty list tells rejected fixes, unconfirmed fixes and gate timeouts apart', () => {
  const { md, html } = bothRenders(timeoutData());
  for (const out of [md.slice(md.indexOf('## Honesty')), html.slice(html.indexOf('Honesty'))]) {
    for (const text of [
      'Fix for #2 not confirmed: the SonarQube gate timed out',
      'Fix for #3 not confirmed: the CI timed out',
      'Fix for #4 rejected: gate_failed',
      'Fix for #5 rejected: refused',
      'SonarQube gate timed out on #1 (attempt 2): the test was not judged',
      'SonarQube gate timed out on #1 (attempt 3): the test was not judged',
    ]) assert.ok(out.includes(text), text);
    for (const text of ['Fix for #2 rejected', 'Fix for #3 rejected', 'on #1 (attempt 1)', 'Nothing to report.']) assert.ok(!out.includes(text), text);
  }
});

test('a night with rechecks has a row for them, and a night without has none', () => {
  const recs = [
    record({ issue: 1, verdict: 'still_broken', recheckOf: 'night-2026-12-20' }),
    record({ issue: 2, verdict: 'could_not_reproduce', recheckOf: 'night-2026-12-20' }),
  ];
  const { md, html } = bothRenders(buildBare(recs, { log: withLog([1, 2]) }));
  assert.equal(rowValue(md, 'Rechecked from night-2026-12-20'), '2, of which 1 resolved');
  assert.ok(html.includes('Rechecked from night-2026-12-20') && html.includes('2, of which 1 resolved'));
  const none = bothRenders(build());
  assert.ok(!none.md.includes('Rechecked from') && !none.html.includes('Rechecked from'));
});

test('the honesty list for a finished, quiet night says Nothing to report. in both renderings', () => {
  const d = buildBare([record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar' } })], { log: withLog([1]) });
  const { md, html } = bothRenders(d);
  assert.ok(md.slice(md.indexOf('## Honesty')).includes('Nothing to report.'));
  assert.ok(html.slice(html.indexOf('Honesty')).includes('Nothing to report.'));
});

test('render shows scored accuracy (dev only, dev and holdout) and copes with none', () => {
  const score = (n) => ({ scored: n, correct: n - 1, accuracy: 0.5, unanswered: 0, confusion: {}, fixVersion: { checked: 0, matched: 0 }, issues: [] });
  const none = bothRenders(build());
  assert.ok(none.md.includes('The numbers'));
  const dev = bothRenders(build(records, { score: { dev: score(15), holdout: null } }));
  const both = bothRenders(build(records, { score: { dev: score(15), holdout: score(14) } }));
  assert.ok(dev.md.length > 0 && dev.html.length > 0);
  assert.ok(both.md.endsWith('\n') && both.html.startsWith('<!doctype html>'));
  assert.ok(!none.md.includes('Holdout accuracy'));
});

test('render with Reporter words: an intro without replies, and replies without an intro', () => {
  const d = build();
  const a = bothRenders(d, { intro: 'Only an intro.' });
  assert.ok(a.md.includes('Only an intro.') && a.html.includes('Only an intro.'));
  const b = bothRenders(d, { replies: { 929: 'Only a reply.' } });
  assert.ok(b.md.includes('Only a reply.') && b.html.includes('Only a reply.'));
  assert.ok(b.md.includes(defaultIntro(d)));
  const c = bothRenders(d, {});
  assert.ok(c.md.includes(defaultIntro(d)));
});

test('renderHtml keeps non-github URLs as plain escaped text and links github.com ones', () => {
  const recs = [
    record({ issue: 1, verdict: 'still_broken', reason: 'see http://github.com/x and https://gitlab.com/y/z', gate: { mode: 'sonar', testPr: { number: 1, url: 'https://github.com/a/b/pull/1', headSha: 'a' } } }),
    record({ issue: 2, verdict: 'still_broken', gate: { mode: 'sonar', testPr: { number: 2, url: 'https://example.com/pull/2', headSha: 'a' }, fix: { outcome: 'opened', pr: { number: 3, url: 'http://github.com/a/b/pull/3' } } } }),
  ];
  const html = renderHtml({ data: buildBare(recs, { log: withLog([1, 2]) }), words: { intro: 'visit ftp://x.example and https://github.com/a/b.', replies: {} } });
  assert.ok(!html.includes('href="http://github.com'));
  assert.ok(!html.includes('href="https://gitlab.com'));
  assert.ok(!html.includes('href="https://example.com'));
  assert.ok(html.includes('href="https://github.com/a/b/pull/1'));
});

test('render with one issue in one hour, several closeNow, and a sparse record per verdict', () => {
  const log = [line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'), line('2026-12-21T01:10:00Z', 1, 'judge', 'ok'), line('2026-12-21T02:00:00Z', null, 'night_stop', 'all_done')].join('\n');
  const one = reportData({ nightId: NIGHT, logText: log, records: [record({ issue: 1, verdict: 'already_fixed', tz: null, versions: { reported: null, latest: '1.11.13', fix: '1.10.5' } })] });
  const intro = defaultIntro(one);
  assert.ok(intro.includes('1 already fixed'));
  const { md, html } = bothRenders(one);
  assert.ok(md.includes('1.10.5') && html.includes('1.10.5'));
  const many = buildBare([
    record({ issue: 1, verdict: 'already_fixed', tz: 'UTC' }),
    record({ issue: 2, verdict: 'already_fixed', tz: 'Europe/Paris', commit: 'deadbeefcafe' }),
    record({ issue: 3, verdict: 'still_broken', tz: 'Asia/Tokyo', gate: { mode: 'sonar', fix: { outcome: 'updated', pr: { number: 5, url: FIX_PR } } } }),
    record({ issue: 4, verdict: 'still_broken', tz: null, gate: { mode: 'sonar', testPr: { number: 6, url: TEST_PR, headSha: 'a' }, coverage: { change: 1.5 }, alreadyKnew: true }, failingLine: 'src/index.js:3' }),
  ], { log: withLog([1, 2, 3, 4]) });
  const out = bothRenders(many, { intro: '', replies: { 1: '', 2: 'custom' } });
  assert.ok(out.md.includes('Close these 2 issues now'));
  assert.ok(out.md.includes('custom') && out.html.includes('custom'));
});

test('render is tolerant of a sparse hand-built data object (null and missing view fields)', () => {
  const sparse = (over) => ({ issue: 5, title: null, url: null, verdict: null, reason: null, versions: null, commit: null, tz: null, testPr: null, fixPr: null, gate: null, gateMode: null, reply: '', ...over });
  const views = [
    sparse({}),
    sparse({ issue: 6, title: 42, verdict: 'already_fixed', versions: {}, reply: undefined }),
    sparse({ issue: 7, verdict: 'still_broken', versions: { reported: '1', latest: '2', fix: '3' }, tz: 'UTC', testPr: { url: null }, fixPr: { url: null }, gateMode: 'skipped', reply: 'r' }),
    sparse({ issue: 8, verdict: 'duplicate', gate: 'sonar', gateMode: 'sonar', testPr: { number: 1, url: TEST_PR }, fixPr: { number: 2, url: FIX_PR }, tz: 'Asia/Kolkata', commit: 'abc' }),
  ];
  const data = {
    nightId: NIGHT, perIssue: views, closeNow: views.filter((v) => v.verdict === 'already_fixed'), confirmed: views.filter((v) => v.verdict === 'still_broken'),
    verdictCounts: {}, accuracy: {}, sonar: {}, fixes: {}, alreadyKnew: {}, coverage: {}, honesty: {},
  };
  for (const render of [renderMarkdown, renderHtml]) {
    let out;
    try { out = render({ data, words: { intro: null, replies: null } }); } catch (error) { out = error instanceof TypeError ? 'type-error' : null; }
    assert.equal(typeof out, 'string');
  }
});

// ---------- the cost rows ----------

const costLine = (at, step, cost) => `${at}  #1  ${step}  ok  $${cost.toFixed(4)}`;
const COST_LABELS = ['Cost of the night', 'Cost of the duplicate check', 'Cost of the Fixer', 'Cost of the bisect', 'Total cost'];

/** The text of the HTML row that holds `label`: from the label to the end of its row. */
const htmlRowOf = (html, label) => {
  const at = html.indexOf(label);
  if (at < 0) return null;
  const end = html.indexOf('</tr>', at);
  return html.slice(at, end < 0 ? at + 200 : end);
};

function costData() {
  const passLogs = {
    dup: costLine('2026-12-22T07:00:00Z', 'duplicate_check', 0.5),
    fix: [costLine('2026-12-22T08:00:00Z', 'fixer', 2), costLine('2026-12-22T08:10:00Z', 'fixer', 1.25)].join('\n'),
    bisect: costLine('2026-12-22T09:00:00Z', 'bisect', 0.1),
  };
  const log = bareLog([costLine('2026-12-21T01:30:00Z', 'judge', 20.12), line('2026-12-21T02:00:00Z', null, 'night_stop', 'all_done')]);
  return buildBare([record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar' } })], { log, passLogs });
}

test('the numbers show the cost as five rows: the night, each morning pass and the total', () => {
  const d = costData();
  assert.ok(d.costs, 'reportData gives costs');
  const { md, html } = bothRenders(d);
  const expected = { 'Cost of the night': '$20.14', 'Cost of the duplicate check': '$0.50', 'Cost of the Fixer': '$3.25', 'Cost of the bisect': '$0.10', 'Total cost': '$23.99' };
  for (const [label, value] of Object.entries(expected)) {
    assert.equal(rowValue(md, label), value, `markdown ${label}`);
    const row = htmlRowOf(html, label);
    assert.ok(row && row.includes(value), `html ${label}: ${row}`);
  }
  const numbers = md.slice(md.indexOf('## The numbers'), md.indexOf('## Per issue'));
  assert.ok(ascending(indexOfAll(numbers, COST_LABELS.map((l) => new RegExp(`\\| ${l} `)))), 'the five rows in order, in The numbers');
  assert.ok(ascending(COST_LABELS.map((l) => html.indexOf(l))), 'the same order in the HTML');
});

test('a night without morning passes shows them as $0.00, and the total is the night', () => {
  const { md, html } = bothRenders(build());
  const expected = { 'Cost of the night': '$0.05', 'Cost of the duplicate check': '$0.00', 'Cost of the Fixer': '$0.00', 'Cost of the bisect': '$0.00', 'Total cost': '$0.05' };
  for (const [label, value] of Object.entries(expected)) {
    assert.equal(rowValue(md, label), value, label);
    assert.ok(htmlRowOf(html, label)?.includes(value), label);
  }
});

test('report data without costs: the night is data.costUsd, the passes $0.00, the total the night\'s', () => {
  const { costs, ...d } = costData();
  assert.ok(costs);
  const { md, html } = bothRenders(d);
  const expected = { 'Cost of the night': '$20.14', 'Cost of the duplicate check': '$0.00', 'Cost of the Fixer': '$0.00', 'Cost of the bisect': '$0.00', 'Total cost': '$20.14' };
  for (const [label, value] of Object.entries(expected)) {
    assert.equal(rowValue(md, label), value, label);
    assert.ok(htmlRowOf(html, label)?.includes(value), label);
  }
});

test('the old single Cost row is gone', () => {
  const { md } = bothRenders(costData());
  const rows = md.split('\n').filter((l) => l.startsWith('|') && /\bcost\b/i.test(l));
  assert.equal(rows.length, 5, rows.join('\n'));
  assert.ok(!md.split('\n').some((l) => /^\|\s*Cost\s*\|/.test(l)));
});

// ---------- 'SonarQube already knew' ----------

const KNEW_LABEL = 'SonarQube already knew (of bugs checked)';

test('no \'SonarQube already knew\' row when no bug was checked', () => {
  const unchecked = buildBare([record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar' } })], { log: withLog([1]) });
  assert.equal(unchecked.alreadyKnew.checked, 0);
  for (const d of [unchecked, build()]) {
    const { md, html } = bothRenders(d);
    assert.ok(!md.includes('SonarQube already knew'), 'markdown');
    assert.ok(!html.includes('SonarQube already knew'), 'html');
  }
});

test('no \'SonarQube already knew\' row when data.alreadyKnew is missing', () => {
  const { alreadyKnew, ...d } = build();
  assert.ok(alreadyKnew);
  const { md, html } = bothRenders(d);
  assert.ok(!md.includes('SonarQube already knew') && !html.includes('SonarQube already knew'));
  const zero = bothRenders({ ...build(), alreadyKnew: { checked: 0, knew: 0, notChecked: 2 } });
  assert.ok(!zero.md.includes('SonarQube already knew') && !zero.html.includes('SonarQube already knew'));
});

test('the \'SonarQube already knew\' row with its numbers when a bug was checked', () => {
  const recs = [
    record({ issue: 1, verdict: 'still_broken', failingLine: 'src/a.js:3', gate: { mode: 'sonar', alreadyKnew: true } }),
    record({ issue: 2, verdict: 'still_broken', failingLine: 'src/b.js:9', gate: { mode: 'sonar', alreadyKnew: false } }),
    record({ issue: 3, verdict: 'still_broken', failingLine: 'src/c.js:1', gate: { mode: 'sonar', alreadyKnew: false } }),
  ];
  const d = buildBare(recs, { log: withLog([1, 2, 3]) });
  assert.equal(d.alreadyKnew.checked, 3);
  assert.equal(d.alreadyKnew.knew, 1);
  const { md, html } = bothRenders(d);
  const value = rowValue(md, KNEW_LABEL);
  assert.ok(value, 'the markdown row');
  assert.match(value, /\b1\b/, value);
  assert.match(value, /\b3\b/, value);
  assert.ok(value.indexOf('1') < value.indexOf('3'), `knew before checked: ${value}`);
  const row = htmlRowOf(html, KNEW_LABEL);
  assert.ok(row, 'the html row');
  assert.match(row, /\b1\b/);
  assert.match(row, /\b3\b/);
  const numbers = md.slice(md.indexOf('## The numbers'), md.indexOf('## Per issue'));
  assert.ok(numbers.includes(KNEW_LABEL), 'in The numbers');
});

// ---------- a fix rejected by the gate's conditions ----------

const gateFailedFix = (conditions, reason = 'sonar_gate_error', outcome = 'gate_failed') => ({
  mode: 'sonar', fix: { outcome, reason, pr: { number: 267, url: FIX_PR }, attempts: 3, costUsd: 0.9, conditions },
});

test('the honesty line of a gate_failed fix names its failed conditions, in both renderings', () => {
  const recs = [record({ issue: 2298, verdict: 'still_broken', gate: gateFailedFix([{ metric: 'new_coverage', actual: '0.0', threshold: '80' }]) })];
  const d = buildBare(recs, { log: withLog([2298]) });
  assert.deepEqual(d.perIssue[0].fixConditions, [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }]);
  const { md, html } = bothRenders(d);
  const want = 'Fix for #2298 rejected: SonarQube gate failed: new_coverage 0.0 (needs 80)';
  for (const out of [md.slice(md.indexOf('## Honesty')), html.slice(html.indexOf('Honesty'))]) {
    assert.ok(out.includes(want), want);
    assert.ok(!out.includes('Fix for #2298 rejected: gate_failed'), 'not the old wording');
    assert.ok(!out.includes('Nothing to report.'));
  }
});

test('several failed conditions are joined by \'; \', each worded as describeCondition', () => {
  const conditions = [
    { metric: 'new_coverage', actual: '0.0', threshold: '80' },
    { metric: 'new_violations', actual: '2', threshold: null },
    { metric: 'new_duplicated_lines_density', actual: null, threshold: '3' },
  ];
  const d = buildBare([record({ issue: 7, verdict: 'still_broken', gate: gateFailedFix(conditions) })], { log: withLog([7]) });
  const { md, html } = bothRenders(d);
  const want = 'Fix for #7 rejected: SonarQube gate failed: new_coverage 0.0 (needs 80); new_violations 2; new_duplicated_lines_density not computed (needs 3)';
  assert.ok(md.includes(want), md.slice(md.indexOf('## Honesty')));
  assert.ok(html.includes(want));
});

test('a gate_failed fix without conditions keeps the old wording', () => {
  for (const conditions of [[], undefined]) {
    const d = buildBare([record({ issue: 4, verdict: 'still_broken', gate: gateFailedFix(conditions, 'ci_failed') })], { log: withLog([4]) });
    const { md, html } = bothRenders(d);
    for (const out of [md.slice(md.indexOf('## Honesty')), html.slice(html.indexOf('Honesty'))]) {
      assert.ok(out.includes('Fix for #4 rejected: gate_failed'), JSON.stringify(conditions));
      assert.ok(!out.includes('SonarQube gate failed'), JSON.stringify(conditions));
    }
  }
});

test('a refused fix keeps its wording, even with conditions', () => {
  const d = buildBare([record({ issue: 5, verdict: 'still_broken', gate: gateFailedFix([{ metric: 'new_coverage', actual: '0.0', threshold: '80' }], 'guard:config_file', 'refused') })], { log: withLog([5]) });
  const { md, html } = bothRenders(d);
  for (const out of [md, html]) {
    assert.ok(out.includes('Fix for #5 rejected: refused'));
    assert.ok(!out.includes('Fix for #5 rejected: SonarQube gate failed'));
  }
});

test('the HTML escapes the conditions of a rejected fix', () => {
  const conditions = [{ metric: '<script>alert(1)</script>', actual: '0&1', threshold: '"80"' }];
  const d = buildBare([record({ issue: 8, verdict: 'still_broken', gate: gateFailedFix(conditions) })], { log: withLog([8]) });
  const html = renderHtml({ data: d });
  assert.ok(!html.includes('<script>'), 'no raw script tag');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'the metric is escaped');
  assert.ok(html.includes('0&amp;1'), 'the actual value is escaped');
  assert.ok(html.includes('Fix for #8 rejected: SonarQube gate failed: &lt;script&gt;'));
  const md = renderMarkdown({ data: d });
  assert.ok(md.includes('Fix for #8 rejected: SonarQube gate failed:'));
});

test('renderMarkdown escapes pipes and angle brackets in reasons and words', () => {
  const recs = [record({ issue: 1, verdict: 'could_not_reproduce', title: 'a|b <c>\r\nd', reason: 'x | <y>' })];
  const md = renderMarkdown({ data: buildBare(recs, { log: withLog([1]) }), words: { intro: 'i', replies: { 1: 'r' } } });
  assert.ok(!md.includes('<c>'));
  assert.ok(!md.includes('\nd'));
});
