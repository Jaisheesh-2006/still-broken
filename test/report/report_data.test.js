import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MORNING_PASSES, REPORT_VERDICTS, parseNightLog, plainReason, replyFor, reportData, shortCommit } from '../../src/report/report_data.js';

const NIGHT = 'night-2026-12-21';
const SHA = '1a2b3c4d5e'.repeat(4);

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

const TIMED_OUT = 'our quality check timed out before it could judge the test';

test('plainReason explains a gate timeout and a missing reason, and keeps every other reason', () => {
  assert.equal(plainReason('sonar_timeout'), TIMED_OUT);
  assert.equal(plainReason('sonar_rejected:timeout'), TIMED_OUT, 'the older code');
  for (const none of ['', null, undefined]) assert.equal(plainReason(none), 'no reason recorded');
  for (const other of ['sonar_rejected:new_issues', 'the test passes everywhere']) assert.equal(plainReason(other), other);
});

test('replyFor could_not_reproduce words a gate timeout (new and older code) and an empty reason', () => {
  const base = { verdict: 'could_not_reproduce', versions: { reported: '1.8.0', latest: '1.11.13' } };
  const text = (reason) =>
    `We could not reproduce this on dayjs 1.8.0 or 1.11.13 (${reason}). More detail on the input and the expected output would help.`;
  assert.equal(replyFor({ ...base, reason: 'sonar_timeout' }), text(TIMED_OUT));
  assert.equal(replyFor({ ...base, reason: 'sonar_rejected:timeout' }), text(TIMED_OUT));
  assert.equal(replyFor({ ...base, reason: '' }), text('no reason recorded'));
});

test('replyFor duplicate without duplicateOf says #unknown', () => {
  assert.equal(replyFor({ verdict: 'duplicate' }), 'This looks like a duplicate of #unknown: both fail the same way.');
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

// ---------- reportData: the cost of the night and its morning passes ----------

const nightCostLog = [
  line('2026-12-21T01:00:00Z', 1, 'judge', 'ok', 1.5),
  line('2026-12-21T02:00:00Z', 2, 'judge', 'ok', 0.25),
].join('\n');
const passLog = (step, ...costs) => costs.map((c, i) => line(`2026-12-22T07:0${i}:00Z`, 1, step, 'ok', c)).join('\n');

test('MORNING_PASSES: dup, fix and bisect in their run order, frozen', () => {
  assert.deepEqual([...MORNING_PASSES], ['dup', 'fix', 'bisect']);
  assert.ok(Object.isFrozen(MORNING_PASSES));
});

test('reportData costs: the night and each pass log, and their total; costUsd stays the night alone', () => {
  const passLogs = { dup: passLog('duplicate_check', 0.1, 0.2), fix: passLog('fixer', 2, 0.5), bisect: passLog('bisect', 0.0125) };
  const d = data({ logText: nightCostLog, passLogs });
  assert.equal(d.costUsd, 1.75);
  assert.deepEqual(d.costs, { night: 1.75, dup: 0.3, fix: 2.5, bisect: 0.0125, total: 4.5625 });
  assert.deepEqual(JSON.parse(JSON.stringify(d.costs)), d.costs, 'plain JSON');
});

test('reportData costs: a pass log that is missing counts $0', () => {
  const d = data({ logText: nightCostLog, passLogs: { fix: passLog('fixer', 0.75) } });
  assert.deepEqual(d.costs, { night: 1.75, dup: 0, fix: 0.75, bisect: 0, total: 2.5 });
  assert.equal(d.costUsd, 1.75);
});

test('reportData costs: no pass logs at all (passLogs {} or left out) is the night alone', () => {
  for (const over of [{}, { passLogs: {} }, { passLogs: undefined }]) {
    const d = data({ logText: nightCostLog, ...over });
    assert.deepEqual(d.costs, { night: 1.75, dup: 0, fix: 0, bisect: 0, total: 1.75 }, JSON.stringify(over));
  }
  assert.deepEqual(data().costs, { night: 0, dup: 0, fix: 0, bisect: 0, total: 0 }, 'an empty night');
});

test('reportData costs: a pass log that is not a string counts as \'\', never an error', () => {
  const passLogs = { dup: 5, fix: null, bisect: { text: passLog('bisect', 9) } };
  const d = data({ logText: nightCostLog, passLogs });
  assert.deepEqual(d.costs, { night: 1.75, dup: 0, fix: 0, bisect: 0, total: 1.75 });
  const mixed = data({ logText: nightCostLog, passLogs: { dup: ['x'], fix: passLog('fixer', 1) } });
  assert.deepEqual(mixed.costs, { night: 1.75, dup: 0, fix: 1, bisect: 0, total: 2.75 });
});

test('reportData costs: unreadable lines of a pass log are skipped; the readable ones still count', () => {
  const fix = [passLog('fixer', 0.4), 'not a log line', '', 'garbage  #x  y  $1.0000', passLog('fixer', 0.1)].join('\n');
  const d = data({ logText: nightCostLog, passLogs: { fix } });
  assert.equal(d.costs.fix, 0.5);
  assert.equal(d.costs.total, 2.25);
  assert.equal(d.costUsd, 1.75);
});

test('reportData costs: each pass and the total are rounded to 4 decimals', () => {
  const d = data({ logText: passLog('judge', 0.1, 0.2), passLogs: { dup: passLog('duplicate_check', 0.1, 0.2), fix: passLog('fixer', 0.1, 0.2) } });
  assert.equal(d.costs.night, 0.3);
  assert.equal(d.costs.dup, 0.3);
  assert.equal(d.costs.fix, 0.3);
  assert.equal(d.costs.total, 0.9);
});

test('reportData costs: a pass log names no issue of the night', () => {
  const d = data({ logText: line('2026-12-21T01:00:00Z', 1, 'judge', 'ok'), passLogs: { fix: line('2026-12-22T07:00:00Z', 77, 'fixer', 'changed', 0.2) } });
  assert.equal(d.issuesChecked, 1);
  assert.deepEqual(byIssue(d.perIssue), [1]);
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

// ---------- reportData: needsHuman ----------

const attemptRun = (attempt, sceptic) => ({ kind: 'attempt', attempt, proof: 'written', reason: 'fails_today', retry: false, sceptic });
const answer = (mistakenReport, reason) => ({ skipped: false, mistakenReport, veto: false, reason });

test('reportData needsHuman lists the flagged confirmed issues by issue; they stay confirmed and counted', () => {
  const records = [
    record({ issue: 40, title: 'T40', verdict: 'still_broken', runs: [attemptRun(1, answer(true, ' The issue misreads it. '))] }),
    record({ issue: 20, title: 'T20', verdict: 'still_broken', runs: [attemptRun(1, answer(false, 'x')), attemptRun(2, answer(true, 'true is correct.'))] }),
    record({ issue: 30, title: 'T30', verdict: 'still_broken', runs: [attemptRun(1, answer(false, 'Faithful.'))] }),
  ];
  const d = data({ logText: nightLog(40, 30, 20), records });
  const urlOf = (issue) => d.confirmed.find((view) => view.issue === issue).url;
  assert.deepEqual(d.needsHuman, [
    { issue: 20, title: 'T20', url: urlOf(20), reason: 'true is correct.' },
    { issue: 40, title: 'T40', url: urlOf(40), reason: 'The issue misreads it.' },
  ]);
  assert.match(d.needsHuman[0].url, /\/20$/);
  assert.deepEqual(byIssue(d.confirmed), [20, 30, 40]);
  assert.equal(d.verdictCounts.still_broken, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
});

test('reportData needsHuman leaves out other verdicts, old records, undecided flags and issues the night did not touch', () => {
  const flag = [attemptRun(1, answer(true, 'Misread.'))];
  const records = [
    record({ issue: 1, verdict: 'already_fixed', runs: flag }),
    record({ issue: 2, verdict: 'could_not_reproduce', runs: flag }),
    record({ issue: 3, verdict: null, runs: flag }),
    record({ issue: 4, verdict: 'still_broken', runs: [attemptRun(1, { skipped: false, veto: false, reason: 'Faithful.' })] }),
    record({ issue: 5, verdict: 'still_broken', runs: [...flag, attemptRun(2, answer(false, 'Faithful.'))] }),
    record({ issue: 77, verdict: 'still_broken', runs: flag }),
  ];
  assert.deepEqual(data({ logText: nightLog(1, 2, 3, 4, 5, 6), records }).needsHuman, []);
  assert.deepEqual(data().needsHuman, []);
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
  assert.equal(d.sonar.rejectedTests, 2, 'a timeout is not a rejection');
  assert.deepEqual(d.sonar.rejectedRules, { 'js:S1': 2, 'js:S2': 1 });
  assert.equal(d.sonar.timeouts, 1);
  assert.deepEqual(d.honesty.gateTimeouts, [{ issue: 2, attempt: 1 }]);
});

test('reportData counts every gate run that timed out, whatever reason code the record has', () => {
  const timeout = (attempt) => ({ ...gateRun('timeout'), attempt });
  const gate = { mode: 'sonar' };
  const records = [
    record({ issue: 1, verdict: 'could_not_reproduce', reason: 'sonar_timeout', gate, runs: [timeout(1), timeout(2)] }),
    record({ issue: 2, verdict: 'could_not_reproduce', reason: 'sonar_rejected:timeout', gate, runs: [timeout(1)] }),
    record({ issue: 3, verdict: 'still_broken', gate, runs: [gateRun('skipped')] }),
  ];
  const d = data({ logText: nightLog(1, 2, 3), records });
  assert.equal(d.sonar.testsGated, 2);
  assert.equal(d.sonar.rejectedTests, 0);
  assert.deepEqual(d.sonar.rejectedRules, {});
  assert.equal(d.sonar.timeouts, 3);
  assert.deepEqual(d.honesty.gateTimeouts, [{ issue: 1, attempt: 1 }, { issue: 1, attempt: 2 }, { issue: 2, attempt: 1 }]);
  assert.ok(d.perIssue[0].reply.includes(TIMED_OUT));
  assert.ok(d.perIssue[1].reply.includes(TIMED_OUT));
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

test('reportData fixConditions: the fix\'s failed gate conditions, as { metric, actual, threshold }', () => {
  const conditions = [{ metric: 'new_coverage', actual: '0.0', threshold: '80' }];
  const fixed = record({ issue: 2298, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'gate_failed', reason: 'sonar_gate_error', pr: { number: 267, url: 'https://github.com/f/d/pull/267' }, attempts: 3, costUsd: 0.9, conditions } } });
  const d = data({ logText: nightLog(2298), records: [fixed] });
  assert.deepEqual(d.perIssue[0].fixConditions, conditions);
  assert.equal(d.perIssue[0].fixOutcome, 'gate_failed');
  assert.equal(d.perIssue[0].fixReason, 'sonar_gate_error');
  assert.deepEqual(d.confirmed[0].fixConditions, conditions, 'the confirmed view has them too');
});

test('reportData fixConditions: non-string actual or threshold is null; an entry without a metric is dropped', () => {
  const conditions = [
    { metric: 'new_coverage', actual: 0, threshold: 80 },
    { metric: '', actual: '1', threshold: '0' },
    { actual: '1', threshold: '0' },
    { metric: 5, actual: '1', threshold: '0' },
    null,
    { metric: 'new_violations', actual: '2', extra: 'x' },
  ];
  const rec = record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'gate_failed', reason: 'sonar_gate_error', pr: null, conditions } } });
  const d = data({ logText: nightLog(3), records: [rec] });
  assert.deepEqual(d.perIssue[0].fixConditions, [
    { metric: 'new_coverage', actual: null, threshold: null },
    { metric: 'new_violations', actual: '2', threshold: null },
  ]);
});

test('reportData fixConditions: [] without gate.fix, without conditions, or with conditions not an array', () => {
  const records = [
    record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar' } }),
    record({ issue: 2, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'opened', reason: null, pr: null } } }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'gate_failed', reason: 'ci_failed', conditions: 'new_coverage' } } }),
    record({ issue: 4, verdict: 'already_fixed', gate: null }),
    record({ issue: 5, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'gate_failed', reason: 'sonar_gate_error', conditions: [] } } }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4, 5, 6), records });
  for (const view of d.perIssue) assert.deepEqual(view.fixConditions, [], `#${view.issue}`);
});

test('reportData fixConditions: an issue with another night\'s waiting fix PR has none', () => {
  const d = data({
    logText: nightLog(4),
    records: [record({ issue: 4, verdict: 'still_broken', gate: { mode: 'sonar' } })],
    waitingFixes: { 4: { nightId: 'night-2026-12-20', number: 130, url: 'https://github.com/f/d/pull/130' } },
  });
  assert.deepEqual(d.perIssue[0].fixConditions, []);
});

test('reportData tells a fix that timed out from one that was rejected', () => {
  const fix = (outcome, reason) => ({ mode: 'sonar', fix: { outcome, reason, pr: { number: 1, url: 'https://github.com/f/d/pull/1' } } });
  const records = [
    record({ issue: 1, verdict: 'still_broken', gate: fix('gate_failed', 'sonar_timeout') }),
    record({ issue: 2, verdict: 'still_broken', gate: fix('gate_failed', 'ci_timeout') }),
    record({ issue: 3, verdict: 'still_broken', gate: fix('gate_failed', 'ci_failed') }),
    record({ issue: 4, verdict: 'still_broken', gate: fix('refused', 'guard:config_file') }),
    record({ issue: 5, verdict: 'still_broken', gate: fix('no_fix', 'no_change') }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4, 5), records });
  assert.equal(d.fixes.timedOut, 2);
  assert.equal(d.fixes.rejected, 2);
  assert.equal(d.fixes.waiting, 0);
  assert.equal(d.perIssue[0].fixReason, 'sonar_timeout');
  assert.equal(d.perIssue[2].fixReason, 'ci_failed');
});

// ---------- reportData: another night's waiting fix PR ----------

const WAITING = { nightId: 'night-2026-12-20', number: 130, url: 'https://github.com/f/d/pull/130' };

test('reportData waitingFixes: a confirmed bug shows the other night\'s PR, waiting but not opened', () => {
  const records = [
    record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar' } }),
    record({ issue: 2, verdict: 'still_broken' }),
    record({ issue: 3, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome: 'opened', reason: null, pr: { number: 7, url: 'u7' } } } }),
    record({ issue: 4, verdict: 'still_broken' }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4), records, waitingFixes: { 1: WAITING, 2: { ...WAITING, number: 131, url: null } } });
  const views = d.perIssue.map((v) => [v.fixPr, v.fixFrom, v.fixOutcome, v.fixReason]);
  assert.deepEqual(views[0], [{ number: 130, url: WAITING.url }, 'night-2026-12-20', null, null]);
  assert.deepEqual(views[1], [{ number: 131, url: null }, 'night-2026-12-20', null, null]);
  assert.equal(d.perIssue[2].fixPr.number, 7);
  assert.equal(d.perIssue[2].fixFrom, null);
  assert.equal(d.perIssue[3].fixPr, null);
  assert.equal(d.perIssue[3].fixFrom, null);
  assert.deepEqual(d.confirmed, d.perIssue);
  assert.deepEqual(d.fixes, { opened: 1, waiting: 3, rejected: 0, timedOut: 0 });
  assert.deepEqual(JSON.parse(JSON.stringify(d)), d);
});

test('reportData waitingFixes: a night with its own fix result keeps it, whatever the outcome', () => {
  for (const [outcome, pr] of [['opened', { number: 7, url: 'u7' }], ['gate_failed', { number: 7, url: 'u7' }], ['no_fix', null], ['refused', null]]) {
    const records = [record({ issue: 1, verdict: 'still_broken', gate: { mode: 'sonar', fix: { outcome, reason: 'r', pr } } })];
    const input = { logText: nightLog(1), records };
    const d = data({ ...input, waitingFixes: { 1: WAITING } });
    assert.equal(d.perIssue[0].fixFrom, null, outcome);
    assert.equal(d.perIssue[0].fixOutcome, outcome);
    assert.deepEqual(d, data(input), outcome);
  }
});

test('reportData waitingFixes: used only for a still_broken record of the night', () => {
  const records = [
    record({ issue: 1, verdict: 'already_fixed' }), record({ issue: 2, verdict: 'duplicate', duplicateOf: 9 }),
    record({ issue: 3, verdict: 'could_not_reproduce' }), record({ issue: 4, verdict: null }),
  ];
  const input = { logText: nightLog(1, 2, 3, 4, 5), records };
  const d = data({ ...input, waitingFixes: Object.fromEntries([1, 2, 3, 4, 5, 88].map((n) => [n, WAITING])) });
  assert.equal(d.perIssue.length, 5);
  for (const v of d.perIssue) assert.equal(v.fixFrom, null, `#${v.issue}`);
  assert.equal(d.fixes.waiting, 0);
  assert.deepEqual(d, data(input));
});

test('reportData waitingFixes: {} is the default', () => {
  const input = { logText: nightLog(1), records: [record({ issue: 1, verdict: 'still_broken' })] };
  assert.deepEqual(data({ ...input, waitingFixes: {} }), data(input));
  assert.equal(data(input).perIssue[0].fixFrom, null);
});

// ---------- reportData: rechecks ----------

test('reportData rechecks: the earlier nights, how many were checked and how many resolved', () => {
  const records = [
    record({ issue: 9, verdict: 'still_broken', recheckOf: 'night-b' }),
    record({ issue: 3, verdict: 'could_not_reproduce', recheckOf: 'night-a' }),
    record({ issue: 5, verdict: null, recheckOf: 'night-b' }),
    record({ issue: 4, verdict: 'duplicate', duplicateOf: 9 }),
  ];
  const d = data({ logText: nightLog(9, 3, 5, 4), records });
  assert.deepEqual(d.rechecks, {
    from: ['night-a', 'night-b'],
    checked: 3,
    resolved: 1,
    issues: [
      { issue: 3, from: 'night-a', verdict: 'could_not_reproduce' },
      { issue: 5, from: 'night-b', verdict: null },
      { issue: 9, from: 'night-b', verdict: 'still_broken' },
    ],
  });
  assert.equal(d.perIssue.find((v) => v.issue === 9).recheckOf, 'night-b');
  assert.equal(d.perIssue.find((v) => v.issue === 4).duplicateOf, 9);
});

test('reportData without rechecks, timeouts or fixes counts none', () => {
  const d = data({ logText: nightLog(1), records: [record({ issue: 1, verdict: 'still_broken' })] });
  assert.deepEqual(d.rechecks, { from: [], checked: 0, resolved: 0, issues: [] });
  assert.equal(d.sonar.timeouts, 0);
  assert.equal(d.fixes.timedOut, 0);
  assert.deepEqual(d.honesty.gateTimeouts, []);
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
      ],
    }),
    record({ issue: 7, verdict: 'already_fixed', runs: [{ kind: 'level', level: 'version', note: 'only version-level check' }] }),
    record({ issue: 2, verdict: 'still_broken', runs: [{ kind: 'repro', outcome: 'install_failed' }] }),
    record({ issue: 3, verdict: null }),
  ];
  const states = {
    3: { status: 'failed', error: 'boom' },
    4: { status: 'refused', error: null },
    5: { status: 'running' },
  };
  const d = data({ logText: nightLog(1, 2, 3, 4, 5, 6, 7), records, states });
  assert.deepEqual(d.honesty.vetoes, [{ issue: 1, attempt: 1, reason: 'too weak' }]);
  assert.ok(d.honesty.notRun.some((n) => n.issue === 7 && n.note === 'only version-level check'));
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

test('reportData notRun: only an already_fixed record without a commit gives its level note', () => {
  const level = (kind, note) => ({ kind: 'level', level: kind, note });
  const records = [
    record({ issue: 1, verdict: 'already_fixed', commit: SHA, runs: [level('commit', `commit level: fixed by ${SHA}`)] }),
    record({ issue: 2, verdict: 'already_fixed', runs: [level('version', 'version level: step_cap')] }),
    record({ issue: 3, verdict: 'still_broken', runs: [level('version', 'version level: old note')] }),
    record({ issue: 4, verdict: 'could_not_reproduce', runs: [level('version', 'version level: old note')] }),
    record({ issue: 5, verdict: 'duplicate', duplicateOf: 3, runs: [level('version', 'version level: old note')] }),
  ];
  const d = data({ logText: nightLog(1, 2, 3, 4, 5), records });
  assert.deepEqual(d.honesty.notRun, [{ issue: 2, note: 'version level: step_cap' }]);
});

// ---------- a shared fixing commit, duplicates and the duplicate check ----------

test('shortCommit: the first 10 characters of a full hash, any other text as it is', () => {
  assert.equal(shortCommit(SHA), '1a2b3c4d5e');
  for (const text of ['abc123', '', SHA.slice(0, 39), `${SHA}0`]) assert.equal(shortCommit(text), text);
});

test('replyFor already_fixed names the short commit, and the older issue with the same fix', () => {
  const start = 'This no longer reproduces: a test written from this report fails on dayjs 1.8.0 and passes on 1.10.5 and later (today 1.11.13).';
  const end = ' Regression test: https://github.com/f/dayjs/pull/7. It looks safe to close.';
  assert.equal(replyFor(fixed({ commit: SHA, sameFixAs: null })), `${start} Fixed by commit 1a2b3c4d5e.${end}`);
  assert.equal(replyFor(fixed({ commit: SHA, sameFixAs: 1272 })), `${start} Fixed by commit 1a2b3c4d5e. It is the same fix as #1272.${end}`);
  assert.equal(replyFor(fixed({ commit: 'abc123' })), `${start} Fixed by commit abc123.${end}`);
});

test('two issues with one fixing commit both stay already_fixed; only the newer names the older', () => {
  const records = [
    fixed({ issue: 1300, commit: SHA, sameFixAs: 1272 }),
    fixed({ issue: 1272, commit: SHA, sameFixAs: null }),
  ];
  const d = data({ logText: nightLog(1272, 1300), records });
  assert.equal(d.verdictCounts.already_fixed, 2);
  assert.equal(d.verdictCounts.duplicate, 0);
  assert.deepEqual(d.duplicates, []);
  assert.deepEqual(d.closeNow.map((v) => [v.issue, v.verdict, v.commit, v.sameFixAs, v.duplicateOf]), [
    [1272, 'already_fixed', SHA, null, null],
    [1300, 'already_fixed', SHA, 1272, null],
  ]);
  assert.ok(!d.closeNow[0].reply.includes('same fix'));
  assert.ok(d.closeNow[1].reply.includes('It is the same fix as #1272.'));
  assert.deepEqual(d.honesty.notRun, []);
});

test('the older issue with the same fix may be from another night', () => {
  const d = data({ logText: nightLog(1300), records: [fixed({ issue: 1300, commit: SHA, sameFixAs: 1272 })] });
  assert.equal(d.issuesChecked, 1);
  assert.equal(d.perIssue[0].verdict, 'already_fixed');
  assert.equal(d.perIssue[0].sameFixAs, 1272);
  assert.ok(d.perIssue[0].reply.includes('#1272'));
});

test('reportData duplicates are the duplicate views, by issue', () => {
  const records = [
    record({ issue: 9, verdict: 'duplicate', duplicateOf: 2 }),
    record({ issue: 3, verdict: 'duplicate', duplicateOf: 2 }),
    record({ issue: 2, verdict: 'still_broken' }),
  ];
  const d = data({ logText: nightLog(9, 3, 2), records });
  assert.deepEqual(d.duplicates.map((v) => [v.issue, v.duplicateOf]), [[3, 2], [9, 2]]);
  assert.deepEqual(d.duplicates[0], d.perIssue.find((v) => v.issue === 3));
});

test('reportData duplicateCheck counts the pairs: same, different and not checked', () => {
  const pair = (other, same, reason = 'r') => ({ kind: 'duplicate_check', with: other, same, reason });
  const records = [
    record({ issue: 5, verdict: 'duplicate', duplicateOf: 2, runs: [pair(2, true), pair(3, false)] }),
    record({ issue: 6, verdict: 'still_broken', runs: [pair(2, false), pair(3, null, 'timeout:exit_143')] }),
    record({ issue: 77, verdict: 'still_broken', runs: [pair(2, true)] }),
  ];
  const d = data({ logText: nightLog(5, 6), records });
  assert.deepEqual(d.duplicateCheck, { pairs: 4, same: 1, different: 2, notChecked: [{ issue: 6, with: 3, reason: 'timeout:exit_143' }] });
  assert.deepEqual(data().duplicateCheck, { pairs: 0, same: 0, different: 0, notChecked: [] });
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
