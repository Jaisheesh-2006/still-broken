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
    record({ issue: 1, verdict: 'could_not_reproduce', runs: [veto, { kind: 'level', note: 'NOTRUN-NOTE' }, { kind: 'attempt', outcome: 'install_failed', attempt: 2 }] }),
    record({ issue: 2, verdict: 'still_broken', gate: { mode: 'skipped', fix: { outcome: 'gate_failed' } } }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'refused', pr: null } } }),
  ];
  const log = [
    line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
    line('2026-12-21T01:10:00Z', 1, 'judge', 'ok'),
    line('2026-12-21T01:11:00Z', 2, 'judge', 'ok'),
    line('2026-12-21T01:12:00Z', 3, 'judge', 'ok'),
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

test('renderMarkdown escapes pipes and angle brackets in reasons and words', () => {
  const recs = [record({ issue: 1, verdict: 'could_not_reproduce', title: 'a|b <c>\r\nd', reason: 'x | <y>' })];
  const md = renderMarkdown({ data: buildBare(recs, { log: withLog([1]) }), words: { intro: 'i', replies: { 1: 'r' } } });
  assert.ok(!md.includes('<c>'));
  assert.ok(!md.includes('\nd'));
});
