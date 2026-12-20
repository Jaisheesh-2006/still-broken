import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPORT_VERDICTS, parseNightLog, replyFor, reportData } from '../../src/report/report_data.js';

const NIGHT = 'night-2026-12-21';

const line = (at, issue, step, result, cost = 0) =>
  `${at}  ${issue === null ? '-' : `#${issue}`}  ${step}  ${result}  $${cost.toFixed(4)}`;

const record = (over = {}) => ({
  issue: 1,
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

const data = (over = {}) =>
  reportData({
    nightId: NIGHT,
    logText: '',
    records: [],
    ...over,
  });

const byIssue = (views) => views.map((v) => v.issue);

// ---------- REPORT_VERDICTS ----------

test('REPORT_VERDICTS lists the five classes, frozen', () => {
  assert.deepEqual([...REPORT_VERDICTS], ['already_fixed', 'still_broken', 'duplicate', 'could_not_reproduce', 'no_verdict']);
  assert.ok(Object.isFrozen(REPORT_VERDICTS));
});

// ---------- parseNightLog ----------

test('parseNightLog parses the contract example', () => {
  const r = parseNightLog('2026-12-21T01:00:00Z  #929  judge  still_broken fails_today  $0.0000\n');
  assert.deepEqual(r, {
    lines: [{ at: '2026-12-21T01:00:00Z', issue: 929, step: 'judge', result: 'still_broken fails_today', costUsd: 0 }],
    unreadable: 0,
  });
});

test('parseNightLog reads night lines with issue null and the cost', () => {
  const r = parseNightLog(line('2026-12-21T01:00:00Z', null, 'night_start', 'ok', 0.1234));
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].issue, null);
  assert.equal(r.lines[0].step, 'night_start');
  assert.equal(r.lines[0].costUsd, 0.1234);
});

test('parseNightLog skips and counts unreadable lines', () => {
  const text = [
    line('2026-12-21T01:00:00Z', 1, 'judge', 'ok'),
    'garbage',
    '',
    '2026-12-21T01:02:00Z  #1  judge',
    line('2026-12-21T01:05:00Z', 2, 'judge', 'ok'),
  ].join('\n');
  const r = parseNightLog(text);
  assert.deepEqual(byIssue(r.lines), [1, 2]);
  assert.ok(r.unreadable >= 2);
});

test('parseNightLog on an empty text gives nothing', () => {
  assert.deepEqual(parseNightLog(''), { lines: [], unreadable: 0 });
});

// ---------- replyFor ----------

const fixed = (over = {}) =>
  record({
    verdict: 'already_fixed',
    tz: 'UTC',
    versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' },
    gate: { testPr: { url: 'https://github.com/f/dayjs/pull/7' } },
    ...over,
  });

test('replyFor already_fixed', () => {
  assert.equal(
    replyFor(fixed()),
    'This no longer reproduces: a test written from this report fails on dayjs 1.8.0 and passes on 1.10.5 and later (today 1.11.13). Regression test: https://github.com/f/dayjs/pull/7. It looks safe to close.',
  );
});

test('replyFor already_fixed names a zone other than UTC', () => {
  const r = replyFor(fixed({ tz: 'Asia/Kolkata' }));
  assert.ok(r.includes('(today 1.11.13) in the time zone Asia/Kolkata. Regression test:'));
  assert.ok(!replyFor(fixed({ tz: null })).includes('time zone'));
  assert.ok(!replyFor(fixed({ tz: 'UTC' })).includes('time zone'));
});

test('replyFor already_fixed with no PR and no versions says not opened and unknown', () => {
  const r = replyFor({ verdict: 'already_fixed', versions: {}, tz: 'UTC' });
  assert.ok(r.includes('not opened'));
  assert.ok(r.includes('unknown'));
});

test('replyFor still_broken, with and without zone and PR', () => {
  const base = { verdict: 'still_broken', versions: { latest: '1.11.13' }, tz: 'UTC', gate: { testPr: { url: 'u' } } };
  assert.equal(replyFor(base), 'This still reproduces on dayjs 1.11.13: a test written from this report fails there. Reproducing test: u.');
  assert.equal(
    replyFor({ ...base, tz: 'Europe/Paris' }),
    'This still reproduces on dayjs 1.11.13 in the time zone Europe/Paris: a test written from this report fails there. Reproducing test: u.',
  );
  assert.equal(
    replyFor({ verdict: 'still_broken', versions: { latest: '1.11.13' }, tz: 'UTC' }),
    'This still reproduces on dayjs 1.11.13: a test written from this report fails there. Reproducing test: not opened.',
  );
  assert.ok(replyFor({ verdict: 'still_broken', versions: {}, tz: 'UTC' }).includes('dayjs unknown'));
});

test('replyFor duplicate', () => {
  assert.equal(
    replyFor({ verdict: 'duplicate', duplicateOf: 933 }),
    'This looks like a duplicate of #933: both fail the same way.',
  );
});

test('replyFor could_not_reproduce', () => {
  assert.equal(
    replyFor({
      verdict: 'could_not_reproduce',
      reason: 'the test passes everywhere',
      versions: { reported: '1.8.0', latest: '1.11.13' },
    }),
    'We could not reproduce this on dayjs 1.8.0 or 1.11.13 (the test passes everywhere). More detail on the input and the expected output would help.',
  );
});

test('replyFor a null verdict gives an empty string', () => {
  assert.equal(replyFor({ verdict: null }), '');
});

// ---------- reportData: log facts ----------

test('reportData on an empty log', () => {
  const d = data();
  assert.equal(d.nightId, NIGHT);
  assert.equal(d.startedAt, null);
  assert.equal(d.endedAt, null);
  assert.equal(d.hours, 0);
  assert.equal(d.finished, false);
  assert.equal(d.stopLine, null);
  assert.equal(d.issuesChecked, 0);
  assert.equal(d.costUsd, 0);
  assert.equal(d.restarts, 0);
  assert.deepEqual(d.perIssue, []);
  assert.deepEqual(d.accuracy, { dev: null, holdout: null });
});

test('reportData reads times, hours, cost, finish and restarts from the log', () => {
  const logText = [
    line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
    line('2026-12-21T01:10:00Z', 1, 'judge', 'ok', 0.5),
    line('2026-12-21T02:00:00Z', null, 'night_start', 'resume'),
    line('2026-12-21T03:00:00Z', 2, 'judge', 'ok', 0.1234),
    line('2026-12-21T03:30:00Z', null, 'night_start', 'resume'),
    line('2026-12-21T04:15:00Z', null, 'night_stop', 'all_done'),
  ].join('\n');
  const d = data({ logText });
  assert.equal(d.startedAt, '2026-12-21T01:00:00Z');
  assert.equal(d.endedAt, '2026-12-21T04:15:00Z');
  assert.equal(d.hours, 3.25);
  assert.equal(d.finished, true);
  assert.equal(d.stopLine, 'all_done');
  assert.equal(d.issuesChecked, 2);
  assert.equal(d.costUsd, 0.6234);
  assert.equal(d.restarts, 2);
});

test('reportData is unfinished without night_stop and restarts never go below 0', () => {
  const d = data({ logText: line('2026-12-21T01:00:00Z', 1, 'judge', 'ok') });
  assert.equal(d.finished, false);
  assert.equal(d.stopLine, null);
  assert.equal(d.restarts, 0);
});

test('reportData counts unreadable log lines in honesty', () => {
  const logText = [line('2026-12-21T01:00:00Z', 1, 'judge', 'ok'), 'bad line', 'another'].join('\n');
  assert.ok(data({ logText }).honesty.unreadableLogLines >= 2);
});

test('reportData rounds the cost to 4 decimals', () => {
  const logText = [
    line('2026-12-21T01:00:00Z', 1, 'a', 'ok', 0.1),
    line('2026-12-21T01:01:00Z', 1, 'b', 'ok', 0.2),
  ].join('\n');
  assert.equal(data({ logText }).costUsd, 0.3);
});

// ---------- reportData: issues and verdicts ----------

const nightLog = (...issues) => issues.map((n, i) => line(`2026-12-21T01:0${i}:00Z`, n, 'judge', 'ok')).join('\n');

test('reportData counts verdicts, ignores other issues, and maps missing or null to no_verdict', () => {
  const logText = nightLog(1, 2, 3, 4, 5, 6);
  const records = [
    record({ issue: 1, verdict: 'already_fixed', versions: { reported: '1.0.0', latest: '1.1.0', fix: '1.0.5' } }),
    record({ issue: 2, verdict: 'still_broken' }),
    record({ issue: 3, verdict: 'duplicate', duplicateOf: 2 }),
    record({ issue: 4, verdict: 'could_not_reproduce' }),
    record({ issue: 5, verdict: null }),
    record({ issue: 77, verdict: 'still_broken' }),
  ];
  const d = data({ logText, records });
  assert.equal(d.issuesChecked, 6);
  assert.deepEqual(d.verdictCounts, {
    already_fixed: 1,
    still_broken: 1,
    duplicate: 1,
    could_not_reproduce: 1,
    no_verdict: 2,
  });
  assert.deepEqual(byIssue(d.perIssue), [1, 2, 3, 4, 5, 6]);
  assert.ok(!byIssue(d.perIssue).includes(77));
  assert.equal(d.perIssue.find((v) => v.issue === 6).verdict, null);
});

test('reportData closeNow and confirmed hold the views of their verdict, by issue', () => {
  const logText = nightLog(30, 10, 20, 40);
  const records = [
    record({ issue: 30, verdict: 'already_fixed', title: 'T30', versions: { reported: '1', latest: '3', fix: '2' } }),
    record({ issue: 10, verdict: 'already_fixed', title: 'T10', versions: { reported: '1', latest: '3', fix: '2' } }),
    record({ issue: 20, verdict: 'still_broken', title: 'T20' }),
    record({ issue: 40, verdict: 'still_broken', title: 'T40' }),
  ];
  const d = data({ logText, records });
  assert.deepEqual(byIssue(d.closeNow), [10, 30]);
  assert.deepEqual(byIssue(d.confirmed), [20, 40]);
  assert.deepEqual(byIssue(d.perIssue), [10, 20, 30, 40]);
  assert.equal(d.closeNow[0].title, 'T10');
});

test('reportData views carry the record facts and the code-written reply', () => {
  const rec = record({
    issue: 5,
    title: 'Five',
    verdict: 'already_fixed',
    reason: 'why',
    tz: 'Asia/Tokyo',
    proofFile: 'proofs/5.js',
    commit: 'abc123',
    versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' },
    gate: {
      mode: 'sonar',
      testPr: { number: 9, url: 'https://github.com/f/dayjs/pull/9', headSha: 'sha' },
      merge: { outcome: 'merged', reason: 'ok' },
      fix: { outcome: 'opened', pr: { number: 10, url: 'https://github.com/f/dayjs/pull/10' } },
    },
    costUsd: 0.5,
  });
  const v = data({ logText: nightLog(5), records: [rec] }).perIssue[0];
  assert.equal(v.issue, 5);
  assert.equal(v.title, 'Five');
  assert.equal(v.verdict, 'already_fixed');
  assert.equal(v.reason, 'why');
  assert.equal(v.tz, 'Asia/Tokyo');
  assert.equal(v.proofFile, 'proofs/5.js');
  assert.equal(v.commit, 'abc123');
  assert.deepEqual(v.versions, rec.versions);
  assert.equal(v.fixOutcome, 'opened');
  assert.equal(v.costUsd, 0.5);
  assert.equal(v.reply, replyFor(rec));
  assert.ok(JSON.stringify(v.testPr).includes('https://github.com/f/dayjs/pull/9'));
  assert.ok(JSON.stringify(v.fixPr).includes('https://github.com/f/dayjs/pull/10'));
  assert.ok(JSON.stringify(v.merge).includes('merged'));
});

test('reportData result is plain JSON', () => {
  const d = data({ logText: nightLog(1), records: [record({ issue: 1, verdict: 'still_broken' })] });
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
});

// ---------- reportData: sonar ----------

const gateRun = (outcome, rules = []) => ({ kind: 'gate', attempt: 1, outcome, reason: 'r', rules });

test('reportData sonar counts gated tests, rejected tests over every attempt, and rejected rules', () => {
  const records = [
    record({
      issue: 1,
      verdict: 'still_broken',
      gate: { mode: 'sonar' },
      runs: [gateRun('failed', ['js:S1', 'js:S2']), gateRun('failed', ['js:S1']), gateRun('passed')],
    }),
    record({ issue: 2, verdict: 'already_fixed', gate: { mode: 'sonar' }, runs: [gateRun('timeout', ['js:S9'])] }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar' }, runs: [gateRun('passed')] }),
    record({ issue: 4, verdict: 'still_broken', runs: [{ kind: 'repro' }] }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4), records });
  assert.equal(d.sonar.testsGated, 3);
  assert.equal(d.sonar.rejectedTests, 3);
  assert.deepEqual(d.sonar.rejectedRules, { 'js:S1': 2, 'js:S2': 1, 'js:S9': 1 });
});

test('reportData sonar ungated counts verdicts whose gate mode is skipped', () => {
  const records = [
    record({ issue: 1, verdict: 'still_broken', gate: { mode: 'skipped' } }),
    record({ issue: 2, verdict: 'already_fixed', gate: { mode: 'skipped' } }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar' } }),
  ];
  assert.equal(data({ logText: nightLog(1, 2, 3), records }).sonar.ungated, 2);
});

// ---------- reportData: edits blocked ----------

test('reportData counts blocked edits from JSONL, skipping a bad line', () => {
  const refusalsText = [
    JSON.stringify({ rule: 'no_edit_eval', path: 'eval/dev.json' }),
    'this is not json',
    JSON.stringify({ rule: 'no_edit_eval', path: 'eval/x' }),
    JSON.stringify({ rule: 'no_sonar_edit', path: 'sonar.properties' }),
    '',
  ].join('\n');
  const d = data({ refusalsText });
  assert.equal(d.editsBlocked, 3);
  // The contract does not name the JSONL field that holds the rule, so only the shape is checked.
  assert.equal(typeof d.editsBlockedByRule, 'object');
  assert.ok(d.editsBlockedByRule !== null);
});

test('reportData without refusals has none blocked', () => {
  const d = data();
  assert.equal(d.editsBlocked, 0);
  assert.deepEqual(d.editsBlockedByRule, {});
});

// ---------- reportData: fixes ----------

test('reportData counts fix PRs: opened, waiting, rejected', () => {
  const fix = (outcome, pr) => ({ mode: 'sonar', fix: { outcome, ...(pr ? { pr: { number: 1, url: 'https://github.com/f/d/pull/1' } } : {}) } });
  const records = [
    record({ issue: 1, verdict: 'still_broken', gate: fix('opened', true) }),
    record({ issue: 2, verdict: 'still_broken', gate: fix('updated', true) }),
    record({ issue: 3, verdict: 'still_broken', gate: fix('gate_failed', false) }),
    record({ issue: 4, verdict: 'still_broken', gate: fix('refused', false) }),
    record({ issue: 5, verdict: 'still_broken', gate: { mode: 'sonar' } }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4, 5), records });
  assert.equal(d.fixes.opened, 2);
  assert.equal(d.fixes.waiting, 2);
  assert.equal(d.fixes.rejected, 2);
});

// ---------- reportData: alreadyKnew ----------

test('reportData alreadyKnew counts checked, knew and notChecked confirmed bugs', () => {
  const records = [
    record({ issue: 1, verdict: 'still_broken', failingLine: 'src/a.js:3', gate: { alreadyKnew: true } }),
    record({ issue: 2, verdict: 'still_broken', failingLine: 'src/b.js:9', gate: { alreadyKnew: false } }),
    record({ issue: 3, verdict: 'still_broken', failingLine: 'src/c.js:1', gate: {} }),
    record({ issue: 4, verdict: 'still_broken', failingLine: null, gate: { alreadyKnew: true } }),
    record({ issue: 5, verdict: 'already_fixed', failingLine: null }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4, 5), records });
  assert.equal(d.alreadyKnew.checked, 2);
  assert.equal(d.alreadyKnew.knew, 1);
  assert.equal(d.alreadyKnew.notChecked, 2);
});

// ---------- reportData: coverage ----------

test('reportData coverage sums numeric changes to 2 decimals', () => {
  const cov = (change) => ({ mode: 'sonar', coverage: { before: 80, after: 80 + (change ?? 0), change } });
  const records = [
    record({ issue: 1, verdict: 'still_broken', gate: cov(0.11) }),
    record({ issue: 2, verdict: 'still_broken', gate: cov(0.22) }),
    record({ issue: 3, verdict: 'still_broken', gate: cov(null) }),
    record({ issue: 4, verdict: 'still_broken', gate: { mode: 'sonar' } }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4), records });
  assert.equal(d.coverage.prs, 2);
  assert.equal(d.coverage.change, 0.33);
});

// ---------- reportData: score ----------

test('reportData passes the score through as accuracy', () => {
  const dev = { scored: 1, correct: 1, accuracy: 1 };
  assert.deepEqual(data({ score: { dev, holdout: null } }).accuracy, { dev, holdout: null });
  assert.deepEqual(data({ score: { dev } }).accuracy, { dev, holdout: null });
  assert.deepEqual(data({ score: null }).accuracy, { dev: null, holdout: null });
});

// ---------- reportData: honesty ----------

test('reportData honesty lists vetoes, checks not run and failed workflows', () => {
  const records = [
    record({
      issue: 1,
      verdict: 'could_not_reproduce',
      runs: [
        { kind: 'attempt', attempt: 1, proof: 'p', reason: 'r', retry: true, sceptic: { skipped: false, veto: true, reason: 'too weak' } },
        { kind: 'attempt', attempt: 2, proof: 'p', reason: 'r', retry: false, sceptic: { skipped: false, veto: false, reason: 'fine' } },
        { kind: 'attempt', attempt: 3, proof: 'p', reason: 'r', retry: false, sceptic: null },
        { kind: 'level', level: 'version', note: 'only version-level check' },
      ],
    }),
    record({ issue: 2, verdict: 'still_broken', runs: [{ kind: 'repro', outcome: 'install_failed' }] }),
    record({ issue: 3, verdict: null }),
  ];
  const states = {
    3: { status: 'failed', error: 'boom' },
    4: { status: 'refused', error: null },
    5: { status: 'running' },
  };
  const d = data({ logText: nightLog(1, 2, 3, 4, 5, 6), records, states });
  assert.deepEqual(d.honesty.vetoes, [{ issue: 1, attempt: 1, reason: 'too weak' }]);
  assert.ok(d.honesty.notRun.some((n) => n.issue === 1 && n.note === 'only version-level check'));
  assert.ok(d.honesty.notRun.some((n) => n.issue === 2));
  const failed = d.honesty.failedWorkflows;
  const f3 = failed.find((f) => f.issue === 3);
  assert.equal(f3.status, 'failed');
  assert.equal(f3.error, 'boom');
  assert.equal(failed.find((f) => f.issue === 4).status, 'refused');
  assert.ok(failed.some((f) => f.issue === 6), 'an issue with no state is listed');
  assert.ok(!failed.some((f) => f.issue === 5), 'a running workflow is not a failure');
  assert.ok(!failed.some((f) => f.issue === 1 || f.issue === 2), 'issues with a verdict are not listed');
});

test('reportData honesty is empty for a clean night', () => {
  const d = data({ logText: nightLog(1), records: [record({ issue: 1, verdict: 'still_broken' })] });
  assert.deepEqual(d.honesty.vetoes, []);
  assert.deepEqual(d.honesty.notRun, []);
  assert.deepEqual(d.honesty.failedWorkflows, []);
  assert.equal(d.honesty.unreadableLogLines, 0);
});

// ---------- reportData: errors ----------

test('reportData throws a TypeError for a bad logText or records', () => {
  assert.throws(() => reportData({ nightId: NIGHT, logText: 5, records: [] }), TypeError);
  assert.throws(() => reportData({ nightId: NIGHT, logText: '', records: {} }), TypeError);
});
