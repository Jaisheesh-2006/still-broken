// Black-box tests of src/cli/report.js, written from its JSDoc contract only (tests by subagent).
// Every dependency is faked: no real file system for the report data, no ledger, no Omega state, no Tirion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseReportArgs, reportCommand } from '../../src/cli/report.js';

const NIGHT = 'night-2026-12-21';
const OTHER_NIGHT = 'night-2026-12-22';
const NOW = Date.parse('2026-12-23T12:00:00Z');

// ---------- synthetic evidence ----------

const line = (at, issue, step, result, cost = 0) => `${at}  ${issue === null ? '-' : `#${issue}`}  ${step}  ${result}  $${cost.toFixed(4)}`;

const LOG_FINISHED = [
  line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
  line('2026-12-21T01:10:00Z', 1, 'judge', 'ok', 0.1),
  line('2026-12-21T02:00:00Z', 2, 'judge', 'ok', 0.2),
  line('2026-12-21T04:15:00Z', null, 'night_stop', 'all_done'),
].join('\n');

const LOG_RUNNING = LOG_FINISHED.split('\n').slice(0, 3).join('\n');

const LOG_OTHER_NIGHT = [
  line('2026-12-22T01:00:00Z', null, 'night_start', 'begin'),
  line('2026-12-22T01:10:00Z', 1, 'judge', 'ok', 0.1),
  line('2026-12-22T04:00:00Z', null, 'night_stop', 'all_done'),
].join('\n');

const record = (over = {}) => ({
  nightId: NIGHT,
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

const RECORDS = [
  record({ issue: 1, title: 'Alpha parse bug', verdict: 'still_broken' }),
  record({
    issue: 2,
    title: 'Beta format bug',
    verdict: 'already_fixed',
    versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.10.5' },
    gate: { mode: 'sonar', testPr: { number: 9, url: 'https://github.com/fork/dayjs/pull/9', headSha: 'abc' } },
  }),
  record({ issue: 100, title: 'Holdout one', verdict: 'already_fixed', versions: { reported: '1.8.0', latest: '1.11.13', fix: '1.9.0' } }),
  record({ issue: 101, title: 'Holdout two', verdict: 'still_broken' }),
];

// Synthetic answer keys: never the real eval files.
const DEV = JSON.stringify([
  { issue: 1, verdict: 'still_broken' },
  { issue: 2, verdict: 'already_fixed', fixed_in: '1.10.5' },
  { issue: 3, verdict: 'duplicate', duplicate_of: 1 },
  { issue: 4, verdict: 'could_not_reproduce' },
]);
const HOLDOUT = JSON.stringify([
  { issue: 100, verdict: 'already_fixed', fixed_in: '1.9.0' },
  { issue: 101, verdict: 'still_broken' },
]);

const GOOD_WORDS = {
  outcome: 'ok',
  output: { intro: 'Quokka overnight check: {{issuesChecked}} issues were looked at.', replies: { 2: 'Quokka reply: fixed in {{fix}}.' } },
  costUsd: 0.01,
  modelRequests: 1,
  exitCode: 0,
  reason: null,
};

const BAD_WORDS = {
  outcome: 'ok',
  output: { intro: 'Zebra overnight check: 41 issues were looked at.', replies: { 1: 'Zebra reply: it fails in 7 places.' } },
  costUsd: 0.01,
  modelRequests: 1,
  exitCode: 0,
  reason: null,
};

// ---------- the fake world ----------

/**
 * A temp root whose files are served from memory: readText maps <root>/... paths (a missing one throws ENOENT),
 * writeText records and stores, so a later read sees it. Every call is recorded.
 */
async function harness(t, opts = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'report cli '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const at = (...parts) => path.join(root, ...parts);
  const files = new Map();
  files.set(at('eval', 'dev.json'), DEV);
  files.set(at('eval', 'holdout.json'), HOLDOUT);
  for (const [nightId, text] of Object.entries(opts.logs ?? { [NIGHT]: LOG_FINISHED })) files.set(at('runs', `${nightId}.log`), text);
  for (const [rel, text] of Object.entries(opts.files ?? {})) files.set(at(...rel.split('/')), text);

  const h = { root, at, files, reads: [], writes: [], out: [], err: [], stateCalls: [], listCalls: [], tirionCalls: [] };
  h.env = {
    TIRION_EXE: at('tirion', 'tirion.exe'),
    TIRION_SESSION_COST_CAP_USD: '0.5',
    SCEPTIC_MODEL: 'claude-sonnet-5-5',
    TIRION_PROVIDER_PROFILE: 'claude-plan',
    ...opts.env,
  };
  h.deps = {
    root,
    env: h.env,
    now: () => NOW,
    print: (text) => h.out.push(text),
    printError: (text) => h.err.push(text),
    readText: async (file) => {
      h.reads.push(file);
      if (!files.has(file)) throw Object.assign(new Error(`ENOENT: no such file, open '${file}'`), { code: 'ENOENT' });
      return files.get(file);
    },
    writeText: async (file, text) => {
      h.writes.push({ file, text });
      files.set(file, text);
    },
    readStates: async (stateRoot, nightId, issues) => {
      h.stateCalls.push({ root: stateRoot, nightId, issues });
      return opts.states ?? {};
    },
    listRecords: async (arg) => {
      h.listCalls.push(arg);
      return structuredClone(opts.records ?? RECORDS);
    },
    runTirion: async (input) => {
      h.tirionCalls.push(input);
      return opts.words ?? GOOD_WORDS;
    },
  };
  h.run = (argv, over = {}) => reportCommand({ argv, ...h.deps, ...over });
  /** The four report files of a date, absolute. */
  h.reportPaths = (date) => [
    at('reports', `morning-${date}.md`),
    at('reports', `morning-${date}.html`),
    at('reports', `morning-${date}.json`),
    at('docs', 'index.html'),
  ];
  h.written = (file) => h.writes.filter((w) => w.file === file).at(-1)?.text;
  h.holdoutReads = () => h.reads.filter((f) => path.basename(f) === 'holdout.json').length;
  return h;
}

const sorted = (list) => [...list].sort();

// ---------- parseReportArgs ----------

test('parseReportArgs: the contract example', () => {
  assert.deepEqual(parseReportArgs(['--night-id', 'night-2026-12-21', '--holdout']), {
    ok: true,
    options: { nightId: 'night-2026-12-21', holdout: true, words: false },
  });
});

test('parseReportArgs: the flags default to false', () => {
  assert.deepEqual(parseReportArgs(['--night-id', NIGHT]), { ok: true, options: { nightId: NIGHT, holdout: false, words: false } });
});

test('parseReportArgs: --words alone, and both flags in any order', () => {
  assert.deepEqual(parseReportArgs(['--night-id', NIGHT, '--words']).options, { nightId: NIGHT, holdout: false, words: true });
  assert.deepEqual(parseReportArgs(['--words', '--holdout', '--night-id', NIGHT]).options, { nightId: NIGHT, holdout: true, words: true });
  assert.deepEqual(parseReportArgs(['--holdout', '--night-id', NIGHT, '--words']).options, { nightId: NIGHT, holdout: true, words: true });
});

test('parseReportArgs: a night id of 64 characters and every allowed character is accepted', () => {
  for (const nightId of ['n'.repeat(64), 'A.b_c-D', 'trial-1', '9']) {
    assert.deepEqual(parseReportArgs(['--night-id', nightId]), { ok: true, options: { nightId, holdout: false, words: false } }, nightId);
  }
});

test('parseReportArgs: a missing or invalid --night-id is ok false with an error text', () => {
  const cases = [
    [],
    ['--holdout'],
    ['--night-id'],
    ['--night-id', '--holdout'],
    ['--night-id', ''],
    ['--night-id', 'a/b'],
    ['--night-id', 'a b'],
    ['--night-id', '-a'],
    ['--night-id', 'n'.repeat(65)],
  ];
  for (const argv of cases) {
    const result = parseReportArgs(argv);
    assert.equal(result.ok, false, JSON.stringify(argv));
    assert.equal(typeof result.error, 'string', JSON.stringify(argv));
    assert.ok(result.error.length > 0, JSON.stringify(argv));
    assert.ok(!('options' in result), JSON.stringify(argv));
  }
});

test('parseReportArgs: an unknown flag or a positional argument is ok false', () => {
  for (const argv of [
    ['--night-id', NIGHT, '--bogus'],
    ['--night-id', NIGHT, 'extra'],
    ['extra', '--night-id', NIGHT],
    ['--night-id', NIGHT, '--dev'],
    ['--night-id', NIGHT, '--holdout=yes'],
  ]) {
    const result = parseReportArgs(argv);
    assert.equal(result.ok, false, JSON.stringify(argv));
    assert.ok(result.error.length > 0, JSON.stringify(argv));
  }
});

test('parseReportArgs: pure, the argv is not changed and it does not throw', () => {
  const argv = ['--night-id', NIGHT, '--words'];
  assert.deepEqual(parseReportArgs(argv), parseReportArgs(argv));
  assert.deepEqual(argv, ['--night-id', NIGHT, '--words']);
});

// ---------- reportCommand: arguments and the log ----------

test('reportCommand: bad arguments exit 2 with an error line and touch nothing', async (t) => {
  const h = await harness(t);
  for (const argv of [[], ['--night-id'], ['--night-id', 'a/b'], ['--night-id', NIGHT, '--bogus']]) {
    const result = await h.run(argv);
    assert.deepEqual(result, { exitCode: 2, files: [], data: null }, JSON.stringify(argv));
  }
  assert.ok(h.err.length >= 4);
  assert.equal(h.reads.length, 0);
  assert.equal(h.writes.length, 0);
  assert.equal(h.tirionCalls.length, 0);
});

test('reportCommand: a missing log exits 2 with "error: no log for night <id>" and writes nothing', async (t) => {
  const h = await harness(t, { logs: {} });
  const result = await h.run(['--night-id', NIGHT]);
  assert.deepEqual(result, { exitCode: 2, files: [], data: null });
  assert.ok(h.err.some((text) => text.includes(`error: no log for night ${NIGHT}`)), JSON.stringify(h.err));
  assert.equal(h.writes.length, 0);
  assert.equal(h.tirionCalls.length, 0);
});

test('reportCommand: the night log is read from <root>/runs/<nightId>.log', async (t) => {
  const h = await harness(t);
  await h.run(['--night-id', NIGHT]);
  assert.ok(h.reads.includes(h.at('runs', `${NIGHT}.log`)), JSON.stringify(h.reads));
});

// ---------- reportCommand: the files ----------

test('reportCommand: writes the four files, dated by the log\'s last line, and returns their absolute paths', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.ok(result.files.every((file) => path.isAbsolute(file)));
  assert.deepEqual(sorted(result.files), sorted(h.reportPaths('2026-12-21')), 'the date is the last line\'s, not today\'s');
  assert.deepEqual(sorted(h.writes.map((w) => w.file)), sorted(h.reportPaths('2026-12-21')));
  for (const w of h.writes) assert.ok(typeof w.text === 'string' && w.text.length > 0, w.file);
  assert.equal(h.err.length, 0);
});

test('reportCommand: the date is the last log line\'s UTC date, even when the night began the day before', async (t) => {
  const log = [
    line('2026-12-21T23:00:00Z', null, 'night_start', 'begin'),
    line('2026-12-21T23:30:00Z', 1, 'judge', 'ok'),
    line('2026-12-22T00:30:00Z', 2, 'judge', 'ok'),
  ].join('\n');
  const h = await harness(t, { logs: { [NIGHT]: log } });
  const result = await h.run(['--night-id', NIGHT]);
  assert.deepEqual(sorted(result.files), sorted(h.reportPaths('2026-12-22')));
});

test('reportCommand: an empty log is dated today (now)', async (t) => {
  const h = await harness(t, { logs: { [NIGHT]: '' } });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(sorted(result.files), sorted(h.reportPaths('2026-12-23')));
  assert.ok(h.out.includes('report: 0 issues, 0 already fixed, 0 still broken'), JSON.stringify(h.out));
});

test('reportCommand: prints one line per file written and the summary line', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(h.out.length, result.files.length + 1, JSON.stringify(h.out));
  assert.ok(h.out.includes('report: 2 issues, 1 already fixed, 1 still broken'), JSON.stringify(h.out));
  for (const file of result.files) {
    assert.ok(h.out.some((text) => text.includes(path.basename(file))), `a line for ${file}`);
  }
});

test('reportCommand: the .json file holds the report data, which is also the returned data', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT]);
  const json = JSON.parse(h.written(h.at('reports', 'morning-2026-12-21.json')));
  assert.deepEqual(json, result.data);
  assert.equal(json.nightId, NIGHT);
  assert.equal(json.finished, true);
  assert.equal(json.issuesChecked, 2);
  assert.deepEqual(json.perIssue.map((v) => v.issue), [1, 2]);
  assert.equal(json.verdictCounts.already_fixed, 1);
  assert.equal(json.verdictCounts.still_broken, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'plain JSON');
});

test('reportCommand: the .md and .html files list the issues; docs/index.html is the html copy', async (t) => {
  const h = await harness(t);
  await h.run(['--night-id', NIGHT]);
  const md = h.written(h.at('reports', 'morning-2026-12-21.md'));
  const html = h.written(h.at('reports', 'morning-2026-12-21.html'));
  for (const title of ['Alpha parse bug', 'Beta format bug']) {
    assert.ok(md.includes(title), `md has ${title}`);
    assert.ok(html.includes(title), `html has ${title}`);
  }
  assert.ok(!md.includes('Holdout one'), 'issues outside the night are not listed');
  assert.equal(h.written(h.at('docs', 'index.html')), html);
});

test('reportCommand: dev accuracy is always scored; the holdout is not, without --holdout', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.data.accuracy.dev.scored, 4);
  assert.equal(result.data.accuracy.dev.correct, 2);
  assert.equal(result.data.accuracy.holdout, null);
  assert.equal(h.holdoutReads(), 0, 'holdout.json is never read');
  assert.ok(!h.files.has(h.at('reports', 'holdout-score.json')));
});

test('reportCommand: the ledger and Omega\'s state are read; the state only for issues without a verdict', async (t) => {
  const log = [LOG_FINISHED.split('\n').slice(0, 3).join('\n'), line('2026-12-21T03:00:00Z', 3, 'judge', 'ok'), line('2026-12-21T04:15:00Z', null, 'night_stop', 'all_done')].join('\n');
  const states = { 3: { status: 'failed', error: 'boom' } };
  const h = await harness(t, { logs: { [NIGHT]: log }, states });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(h.listCalls.length, 1);
  assert.equal(h.listCalls[0].dir, h.at('runs', 'ledger', NIGHT));
  assert.equal(h.stateCalls.length, 1);
  assert.equal(h.stateCalls[0].root, h.root);
  assert.equal(h.stateCalls[0].nightId, NIGHT);
  assert.deepEqual(sorted(h.stateCalls[0].issues), [3]);
  const failed = result.data.honesty.failedWorkflows.find((f) => f.issue === 3);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'boom');
});

test('reportCommand: blocked edits are counted from runs/refusals/<nightId>.jsonl, and a missing file counts none', async (t) => {
  const refusals = [
    JSON.stringify({ rule: 'no_edit_eval', path: 'eval/dev.json' }),
    'this is not json',
    JSON.stringify({ rule: 'no_sonar_edit', path: 'sonar-project.properties' }),
  ].join('\n');
  const withFile = await harness(t, { files: { [`runs/refusals/${NIGHT}.jsonl`]: refusals } });
  assert.equal((await withFile.run(['--night-id', NIGHT])).data.editsBlocked, 2);
  const without = await harness(t);
  assert.equal((await without.run(['--night-id', NIGHT])).data.editsBlocked, 0);
});

// ---------- reportCommand: the cost of the morning passes ----------

const passLine = (at, step, cost) => line(at, 1, step, 'ok', cost);
const PASS_FILES = {
  [`runs/${NIGHT}-dup.log`]: passLine('2026-12-22T07:00:00Z', 'duplicate_check', 0.25),
  [`runs/${NIGHT}-fix.log`]: [passLine('2026-12-22T08:00:00Z', 'fixer', 1.5), passLine('2026-12-22T08:30:00Z', 'fixer', 0.5)].join('\n'),
  [`runs/${NIGHT}-bisect.log`]: passLine('2026-12-22T09:00:00Z', 'bisect', 0.05),
};

test('reportCommand: each morning pass log is read through readText from <root>/runs/<nightId>-<pass>.log', async (t) => {
  const h = await harness(t, { files: PASS_FILES });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  for (const pass of ['dup', 'fix', 'bisect']) {
    assert.ok(h.reads.includes(h.at('runs', `${NIGHT}-${pass}.log`)), `${pass}: ${JSON.stringify(h.reads)}`);
  }
  assert.deepEqual(result.data.costs, { night: 0.3, dup: 0.25, fix: 2, bisect: 0.05, total: 2.6 });
  assert.equal(result.data.costUsd, 0.3, 'costUsd stays the night alone');
  const md = h.written(h.at('reports', 'morning-2026-12-21.md'));
  assert.ok(md.includes('Cost of the Fixer') && md.includes('$2.00'));
  assert.ok(md.includes('Total cost') && md.includes('$2.60'));
  assert.equal(JSON.parse(h.written(h.at('reports', 'morning-2026-12-21.json'))).costs.total, 2.6);
});

test('reportCommand: a missing pass log (ENOENT) costs $0 and the run still exits 0', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.equal(h.err.length, 0, JSON.stringify(h.err));
  for (const pass of ['dup', 'fix', 'bisect']) assert.ok(h.reads.includes(h.at('runs', `${NIGHT}-${pass}.log`)), pass);
  assert.deepEqual(result.data.costs, { night: 0.3, dup: 0, fix: 0, bisect: 0, total: 0.3 });
  assert.equal(result.files.length, 4);
});

test('reportCommand: some pass logs present, some missing', async (t) => {
  const h = await harness(t, { files: { [`runs/${NIGHT}-fix.log`]: PASS_FILES[`runs/${NIGHT}-fix.log`] } });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.data.costs, { night: 0.3, dup: 0, fix: 2, bisect: 0, total: 2.3 });
});

test('reportCommand: another night\'s pass logs are not read and do not count', async (t) => {
  const h = await harness(t, { files: { [`runs/${OTHER_NIGHT}-fix.log`]: passLine('2026-12-23T08:00:00Z', 'fixer', 9) } });
  const result = await h.run(['--night-id', NIGHT]);
  assert.ok(!h.reads.includes(h.at('runs', `${OTHER_NIGHT}-fix.log`)));
  assert.equal(result.data.costs.fix, 0);
  assert.equal(result.data.costs.total, 0.3);
});

test('reportCommand: without --words the Reporter is never run', async (t) => {
  const h = await harness(t);
  await h.run(['--night-id', NIGHT]);
  assert.equal(h.tirionCalls.length, 0);
});

// ---------- the holdout ----------

test('reportCommand: --holdout before a finished night is refused, and the holdout is not read', async (t) => {
  const h = await harness(t, { logs: { [NIGHT]: LOG_RUNNING } });
  const result = await h.run(['--night-id', NIGHT, '--holdout']);
  assert.deepEqual(result, { exitCode: 2, files: [], data: null });
  assert.ok(h.err.some((text) => text.includes('error: the holdout is scored only after a finished night')), JSON.stringify(h.err));
  assert.equal(h.holdoutReads(), 0);
  assert.equal(h.writes.length, 0);
  assert.equal(h.out.length, 0);
});

test('reportCommand: the same unfinished night without --holdout is reported', async (t) => {
  const h = await harness(t, { logs: { [NIGHT]: LOG_RUNNING } });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.finished, false);
  assert.equal(result.data.accuracy.holdout, null);
});

test('reportCommand: --holdout on a finished night scores both keys and keeps { nightId, score } in reports/holdout-score.json', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT, '--holdout']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.accuracy.dev.scored, 4);
  assert.equal(result.data.accuracy.holdout.scored, 2);
  assert.ok(h.holdoutReads() >= 1);
  const kept = JSON.parse(h.files.get(h.at('reports', 'holdout-score.json')));
  assert.equal(kept.nightId, NIGHT);
  assert.equal(typeof kept.score, 'object');
  assert.ok(kept.score !== null);
  for (const file of h.reportPaths('2026-12-21')) assert.ok(result.files.includes(file), file);
});

test('reportCommand: the holdout is scored once; a later run for the same night reuses the kept score', async (t) => {
  const h = await harness(t);
  const first = await h.run(['--night-id', NIGHT, '--holdout']);
  const readsAfterFirst = h.holdoutReads();
  assert.ok(readsAfterFirst >= 1);
  const second = await h.run(['--night-id', NIGHT, '--holdout']);
  assert.equal(second.exitCode, 0);
  // The numbers-only check may read the key again; the kept score is what is reused.
  assert.ok(h.holdoutReads() - readsAfterFirst <= 1, 'holdout.json is not scored a second time');
  assert.deepEqual(second.data.accuracy.holdout, first.data.accuracy.holdout);
  assert.deepEqual(second.data.accuracy.dev, first.data.accuracy.dev);
  const kept = JSON.parse(h.files.get(h.at('reports', 'holdout-score.json')));
  assert.equal(kept.nightId, NIGHT);
});

test('reportCommand: another night is refused once the holdout was scored', async (t) => {
  const records = [...RECORDS, record({ issue: 100, verdict: 'already_fixed', nightId: OTHER_NIGHT }), record({ issue: 101, verdict: 'still_broken', nightId: OTHER_NIGHT })];
  const h = await harness(t, { logs: { [NIGHT]: LOG_FINISHED, [OTHER_NIGHT]: LOG_OTHER_NIGHT }, records });
  await h.run(['--night-id', NIGHT, '--holdout']);
  const writesBefore = h.writes.length;
  const result = await h.run(['--night-id', OTHER_NIGHT, '--holdout']);
  assert.deepEqual(result, { exitCode: 2, files: [], data: null });
  assert.ok(h.err.some((text) => text.includes(`error: the holdout was already scored for night ${NIGHT}`)), JSON.stringify(h.err));
  assert.equal(h.writes.length, writesBefore, 'nothing more is written');
  assert.equal(JSON.parse(h.files.get(h.at('reports', 'holdout-score.json'))).nightId, NIGHT, 'the kept score is not replaced');
});

test('reportCommand: the other night can still be reported without --holdout after the holdout was scored', async (t) => {
  const h = await harness(t, { logs: { [NIGHT]: LOG_FINISHED, [OTHER_NIGHT]: LOG_OTHER_NIGHT } });
  await h.run(['--night-id', NIGHT, '--holdout']);
  const result = await h.run(['--night-id', OTHER_NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(sorted(result.files), sorted(h.reportPaths('2026-12-22')));
  assert.equal(result.data.accuracy.holdout, null);
});

// ---------- records of other nights, and the holdout check ----------

test('reportCommand: records of another night, or without a nightId, are left out of data, state lookup and scores', async (t) => {
  const noNight = record({ issue: 2, title: 'Beta format bug', verdict: 'already_fixed' });
  delete noNight.nightId;
  const records = [
    record({ issue: 1, title: 'Alpha parse bug', verdict: 'still_broken', nightId: OTHER_NIGHT }),
    noNight,
  ];
  const h = await harness(t, { records });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.verdictCounts.still_broken, 0);
  assert.equal(result.data.verdictCounts.already_fixed, 0);
  assert.equal(result.data.accuracy.dev.correct, 0);
  assert.deepEqual(sorted(h.stateCalls[0].issues), [1, 2]);
  assert.deepEqual(sorted(result.data.honesty.failedWorkflows.map((f) => f.issue)), [1, 2]);
});

test('reportCommand: only this night\'s records count when two nights share the ledger', async (t) => {
  const records = [
    record({ issue: 1, title: 'Alpha parse bug', verdict: 'still_broken' }),
    record({ issue: 2, title: 'Beta format bug', verdict: 'already_fixed', nightId: OTHER_NIGHT }),
  ];
  const h = await harness(t, { records });
  const result = await h.run(['--night-id', NIGHT]);
  assert.equal(result.data.verdictCounts.still_broken, 1);
  assert.equal(result.data.verdictCounts.already_fixed, 0);
  assert.deepEqual(h.stateCalls[0].issues, [2]);
});

const TRIAL = 'trial-1';
const TRIAL_LOG = [
  line('2026-12-21T01:00:00Z', null, 'night_start', 'begin'),
  ...[100, 101, 102, 103, 104].map((n, i) => line(`2026-12-21T0${i + 1}:10:00Z`, n, 'judge', 'ok', 0.1)),
  line('2026-12-21T07:15:00Z', null, 'night_stop', 'all_done'),
].join('\n');
// Key order deliberately differs from numeric order: the error lists missing numbers in this order.
const TRIAL_HOLDOUT = JSON.stringify([104, 100, 101, 102, 103].map((issue) => ({ issue, verdict: 'still_broken' })));
const trialRecord = (issue, over = {}) => record({ issue, title: `Trial ${issue}`, verdict: 'still_broken', nightId: TRIAL, ...over });

async function trialHarness(t, records) {
  return harness(t, {
    logs: { [TRIAL]: TRIAL_LOG },
    files: { 'eval/holdout.json': TRIAL_HOLDOUT },
    records,
  });
}

test('reportCommand: --holdout is refused when the night has no verdict for some holdout issues', async (t) => {
  // 103 has only another night's record, 104 has none; 100-102 are this night's.
  const records = [
    trialRecord(100),
    trialRecord(101),
    trialRecord(102),
    trialRecord(103, { nightId: OTHER_NIGHT }),
  ];
  const h = await trialHarness(t, records);
  const result = await h.run(['--night-id', TRIAL, '--holdout']);
  assert.deepEqual(result, { exitCode: 2, files: [], data: null });
  assert.ok(h.err.some((x) => x === `error: night ${TRIAL} has no verdict for holdout issues 104, 103`), JSON.stringify(h.err));
  assert.ok(!h.files.has(h.at('reports', 'holdout-score.json')));
  assert.equal(h.writes.length, 0);
  assert.equal(h.out.length, 0);
});

test('reportCommand: a record without a nightId does not satisfy the holdout check', async (t) => {
  const noNight = trialRecord(103);
  delete noNight.nightId;
  const records = [trialRecord(100), trialRecord(101), trialRecord(102), noNight, trialRecord(104)];
  const h = await trialHarness(t, records);
  const result = await h.run(['--night-id', TRIAL, '--holdout']);
  assert.equal(result.exitCode, 2);
  assert.ok(h.err.some((x) => x === `error: night ${TRIAL} has no verdict for holdout issues 103`), JSON.stringify(h.err));
  assert.equal(h.writes.length, 0);
});

test('reportCommand: the finished-night check comes before the holdout-verdict check', async (t) => {
  const running = TRIAL_LOG.split('\n').slice(0, 3).join('\n');
  const h = await harness(t, { logs: { [TRIAL]: running }, files: { 'eval/holdout.json': TRIAL_HOLDOUT }, records: [trialRecord(100)] });
  const result = await h.run(['--night-id', TRIAL, '--holdout']);
  assert.equal(result.exitCode, 2);
  assert.ok(h.err.some((x) => x.includes('error: the holdout is scored only after a finished night')), JSON.stringify(h.err));
  assert.ok(!h.err.some((x) => x.includes('has no verdict for holdout issues')));
});

test('reportCommand: the holdout-verdict check comes before the score-once check', async (t) => {
  const h = await trialHarness(t, [trialRecord(100)]);
  h.files.set(h.at('reports', 'holdout-score.json'), JSON.stringify({ nightId: 'night-other', score: {} }));
  const result = await h.run(['--night-id', TRIAL, '--holdout']);
  assert.equal(result.exitCode, 2);
  assert.ok(h.err.some((x) => x.includes('has no verdict for holdout issues 104, 101, 102, 103')), JSON.stringify(h.err));
  assert.ok(!h.err.some((x) => x.includes('already scored')));
});

test('reportCommand: --holdout passes once every holdout issue has a record from the night', async (t) => {
  const h = await trialHarness(t, [100, 101, 102, 103, 104].map((n) => trialRecord(n)));
  const result = await h.run(['--night-id', TRIAL, '--holdout']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.accuracy.holdout.scored, 5);
  assert.equal(result.data.accuracy.holdout.correct, 5);
  assert.equal(JSON.parse(h.files.get(h.at('reports', 'holdout-score.json'))).nightId, TRIAL);
  assert.equal(result.files.length, 4);
});

// ---------- --words ----------

test('reportCommand: --words runs the read-only Reporter once, in <root>/.cache/work/reporter', async (t) => {
  const h = await harness(t, { env: { REPORTER_MODEL: 'claude-opus-5-5' } });
  const result = await h.run(['--night-id', NIGHT, '--words']);
  assert.equal(result.exitCode, 0);
  assert.equal(h.tirionCalls.length, 1);
  const call = h.tirionCalls[0];
  assert.equal(call.role, 'reporter');
  assert.equal(call.nightId, NIGHT);
  assert.equal(call.cwd, h.at('.cache', 'work', 'reporter'));
  assert.equal(typeof call.prompt, 'string');
  assert.ok(call.prompt.includes('<report_data'), 'the prompt carries the report data');
  assert.ok(call.prompt.includes('Alpha parse bug'));
  assert.equal(typeof call.schema, 'object');
  assert.ok(call.schema !== null && 'intro' in call.schema.properties && 'replies' in call.schema.properties);
});

test('reportCommand: --words passes the env settings to Tirion; REPORTER_MODEL wins over SCEPTIC_MODEL', async (t) => {
  const h = await harness(t, { env: { REPORTER_MODEL: 'claude-opus-5-5' } });
  await h.run(['--night-id', NIGHT, '--words']);
  const call = h.tirionCalls[0];
  assert.equal(call.tirionExe, h.env.TIRION_EXE);
  assert.equal(call.model, 'claude-opus-5-5');
  assert.equal(call.providerProfile, 'claude-plan');
  assert.equal(Number(call.costCapUsd), 0.5);
});

test('reportCommand: --words uses SCEPTIC_MODEL when REPORTER_MODEL is not set', async (t) => {
  const h = await harness(t);
  await h.run(['--night-id', NIGHT, '--words']);
  assert.equal(h.tirionCalls[0].model, 'claude-sonnet-5-5');
});

test('reportCommand: --words fills in the placeholders of the Reporter text', async (t) => {
  const h = await harness(t, { words: GOOD_WORDS });
  const result = await h.run(['--night-id', NIGHT, '--words']);
  assert.equal(result.exitCode, 0);
  const md = h.written(h.at('reports', 'morning-2026-12-21.md'));
  assert.ok(md.includes('Quokka overnight check: 2 issues were looked at.'), 'the intro is in the md');
  assert.ok(md.includes('Quokka reply: fixed in 1.10.5.'), 'the reply is in the md');
  const everything = result.files.map((file) => h.written(file)).join('\n');
  assert.ok(everything.includes('Quokka reply: fixed in 1.10.5.'));
  assert.ok(!everything.includes('{{'), 'no placeholder is left');
});

test('reportCommand: --words drops a reply that types a true number itself', async (t) => {
  const words = { ...GOOD_WORDS, output: { intro: GOOD_WORDS.output.intro, replies: { 2: 'Zebra reply: {{fix}} fixed it, so 1.10.5 is fine.' } } };
  const h = await harness(t, { words });
  const result = await h.run(['--night-id', NIGHT, '--words']);
  assert.equal(result.exitCode, 0);
  const everything = result.files.map((file) => h.written(file)).join('\n');
  assert.ok(everything.includes('Quokka overnight check: 2 issues were looked at.'));
  assert.ok(!everything.includes('Zebra'));
  assert.ok(everything.includes('This no longer reproduces'), 'the code-written reply is used');
});

test('reportCommand: --words rejects Reporter text that types a number', async (t) => {
  const h = await harness(t, { words: BAD_WORDS });
  const result = await h.run(['--night-id', NIGHT, '--words']);
  assert.equal(result.exitCode, 0, 'a rejected text is not an error');
  assert.equal(result.files.length, 4);
  const everything = result.files.map((file) => h.written(file)).join('\n');
  assert.ok(!everything.includes('Zebra'), 'neither the intro nor the reply is written');
  assert.ok(everything.includes('Alpha parse bug'), 'the code-written report is still there');
});

test('reportCommand: --words rejects a typed link in a reply but keeps a faithful intro', async (t) => {
  const words = {
    ...GOOD_WORDS,
    output: {
      intro: 'Quokka overnight check: {{issuesChecked}} issues were looked at.',
      replies: { 2: 'Zebra reply: fixed in {{fix}}, see https://github.com/other/repo for the test.' },
    },
  };
  const h = await harness(t, { words });
  const result = await h.run(['--night-id', NIGHT, '--words']);
  const everything = result.files.map((file) => h.written(file)).join('\n');
  assert.ok(everything.includes('Quokka overnight check'));
  assert.ok(!everything.includes('Zebra'));
  assert.ok(!everything.includes('other/repo'));
});

test('reportCommand: --words with --holdout runs the Reporter after scoring, and still prints the same lines', async (t) => {
  const h = await harness(t);
  const result = await h.run(['--night-id', NIGHT, '--holdout', '--words']);
  assert.equal(result.exitCode, 0);
  assert.equal(h.tirionCalls.length, 1);
  assert.equal(result.data.accuracy.holdout.scored, 2);
  assert.ok(h.out.includes('report: 2 issues, 1 already fixed, 1 still broken'), JSON.stringify(h.out));
});

test('reportCommand: a refused run never calls the Reporter', async (t) => {
  const missing = await harness(t, { logs: {} });
  await missing.run(['--night-id', NIGHT, '--words']);
  assert.equal(missing.tirionCalls.length, 0);
  const unfinished = await harness(t, { logs: { [NIGHT]: LOG_RUNNING } });
  await unfinished.run(['--night-id', NIGHT, '--holdout', '--words']);
  assert.equal(unfinished.tirionCalls.length, 0);
});

// ---------- the real defaults, against a temp project root ----------

async function realRoot(t, { log = LOG_FINISHED, records = RECORDS, refusals = null } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'report real '));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'eval'), { recursive: true });
  await mkdir(path.join(root, 'runs', 'ledger', NIGHT), { recursive: true });
  await writeFile(path.join(root, 'eval', 'dev.json'), DEV);
  await writeFile(path.join(root, 'eval', 'holdout.json'), HOLDOUT);
  await writeFile(path.join(root, 'runs', `${NIGHT}.log`), log);
  for (const r of records) await writeFile(path.join(root, 'runs', 'ledger', NIGHT, `${r.issue}.json`), JSON.stringify(r));
  if (refusals) {
    await mkdir(path.join(root, 'runs', 'refusals'), { recursive: true });
    await writeFile(path.join(root, 'runs', 'refusals', `${NIGHT}.jsonl`), refusals);
  }
  return root;
}

async function realRun(root, argv, env = {}) {
  const out = [];
  const err = [];
  const result = await reportCommand({ argv, root, env, now: () => NOW, print: (x) => out.push(x), printError: (x) => err.push(x) });
  return { result, out, err };
}

test('reportCommand defaults: reads the log and ledger and writes the four files under the root (no state file)', async (t) => {
  const root = await realRoot(t, { refusals: JSON.stringify({ rule: 'x' }) });
  const { result, out } = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.files.length, 4);
  for (const file of result.files) {
    assert.ok(file.startsWith(root), file);
    assert.ok((await readFile(file, 'utf8')).length > 0, file);
  }
  assert.equal(result.data.issuesChecked, 2);
  assert.equal(result.data.verdictCounts.already_fixed, 1);
  assert.equal(result.data.editsBlocked, 1);
  assert.ok(out.includes('report: 2 issues, 1 already fixed, 1 still broken'), JSON.stringify(out));
});

test('reportCommand defaults: the pass logs on disk are read; a missing one costs $0', async (t) => {
  const root = await realRoot(t);
  await writeFile(path.join(root, 'runs', `${NIGHT}-fix.log`), PASS_FILES[`runs/${NIGHT}-fix.log`]);
  await writeFile(path.join(root, 'runs', `${NIGHT}-bisect.log`), PASS_FILES[`runs/${NIGHT}-bisect.log`]);
  const { result, err } = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.equal(err.length, 0, JSON.stringify(err));
  assert.deepEqual(result.data.costs, { night: 0.3, dup: 0, fix: 2, bisect: 0.05, total: 2.35 });
});

test('reportCommand defaults: a missing Omega state file gives no state, so an issue without a record is a failed workflow', async (t) => {
  const log = [LOG_FINISHED.split('\n').slice(0, 3).join('\n'), line('2026-12-21T03:00:00Z', 77, 'judge', 'ok'), line('2026-12-21T04:15:00Z', null, 'night_stop', 'all_done')].join('\n');
  const root = await realRoot(t, { log });
  const { result } = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.ok(result.data.honesty.failedWorkflows.some((f) => f.issue === 77));
});

test('reportCommand defaults: another night\'s folder and files directly under the ledger root are not read', async (t) => {
  const root = await realRoot(t);
  const ledger = path.join(root, 'runs', 'ledger');
  await mkdir(path.join(ledger, OTHER_NIGHT), { recursive: true });
  await writeFile(path.join(ledger, OTHER_NIGHT, '1.json'), JSON.stringify(record({ verdict: 'could_not_reproduce', nightId: OTHER_NIGHT })));
  await writeFile(path.join(ledger, '2.json'), JSON.stringify(record({ issue: 2, verdict: 'could_not_reproduce' })));
  const { result } = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.verdictCounts.still_broken, 1);
  assert.equal(result.data.verdictCounts.already_fixed, 1);
  assert.equal(result.data.verdictCounts.could_not_reproduce, 0);
});

// ---------- a fix PR another night opened ----------

const EARLIER = 'night-2026-12-20';
const WAITING_URL = 'https://github.com/fork/dayjs/pull/130';
const fixOf = (outcome, number, url) => ({ mode: 'sonar', fix: { outcome, reason: null, pr: { number, url }, attempts: 1, costUsd: 0.2 } });

/** Adds another night's record of an issue, with its fix result, to a real root. */
async function addOtherFix(root, issue, outcome = 'opened') {
  const dir = path.join(root, 'runs', 'ledger', EARLIER);
  await mkdir(dir, { recursive: true });
  const other = record({ issue, nightId: EARLIER, verdict: 'still_broken', gate: fixOf(outcome, 130, WAITING_URL), updatedAt: '2026-12-20T02:00:00Z' });
  await writeFile(path.join(dir, `${issue}.json`), JSON.stringify(other));
}

/** A real run: its data and the text of the four files, by extension (docs/index.html as `page`). */
async function reportTexts(root) {
  const { result } = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(result.exitCode, 0);
  const read = (...parts) => readFile(path.join(root, ...parts), 'utf8');
  return {
    data: result.data,
    md: await read('reports', 'morning-2026-12-21.md'),
    html: await read('reports', 'morning-2026-12-21.html'),
    json: await read('reports', 'morning-2026-12-21.json'),
    page: await read('docs', 'index.html'),
  };
}

test('reportCommand defaults: a confirmed bug shows the fix PR another night opened, waiting but not opened', async (t) => {
  const root = await realRoot(t);
  await addOtherFix(root, 1);
  const r = await reportTexts(root);
  for (const d of [r.data, JSON.parse(r.json)]) {
    const view = d.confirmed.find((v) => v.issue === 1);
    assert.deepEqual(view.fixPr, { number: 130, url: WAITING_URL });
    assert.equal(view.fixFrom, EARLIER);
    assert.equal(view.fixOutcome, null);
    assert.equal(view.fixReason, null);
    assert.equal(d.fixes.opened, 0);
    assert.equal(d.fixes.waiting, 1);
  }
  for (const text of [r.md, r.html, r.page]) {
    assert.ok(text.includes(WAITING_URL));
    assert.ok(text.includes(` (from ${EARLIER})`));
  }
});

test('reportCommand defaults: a night with its own fix result keeps it', async (t) => {
  const ownUrl = 'https://github.com/fork/dayjs/pull/140';
  const root = await realRoot(t, { records: [record({ verdict: 'still_broken', gate: fixOf('opened', 140, ownUrl) }), RECORDS[1]] });
  await addOtherFix(root, 1);
  const r = await reportTexts(root);
  const view = r.data.confirmed[0];
  assert.equal(view.fixPr.number, 140);
  assert.equal(view.fixFrom, null);
  assert.equal(view.fixOutcome, 'opened');
  assert.equal(r.data.fixes.opened, 1);
  assert.equal(r.data.fixes.waiting, 1);
  for (const text of [r.md, r.html, r.page]) {
    assert.ok(text.includes(ownUrl));
    assert.ok(!text.includes(WAITING_URL));
    assert.ok(!text.includes('(from '));
  }
});

for (const [name, issue, outcome] of [
  ['a waiting PR for an issue with another verdict', 2, 'opened'],
  ['another night\'s failed fix', 1, 'gate_failed'],
]) {
  test(`reportCommand defaults: ${name} leaves the report as it was`, async (t) => {
    const root = await realRoot(t);
    const before = await reportTexts(root);
    await addOtherFix(root, issue, outcome);
    const after = await reportTexts(root);
    assert.deepEqual(after, before);
    assert.ok(after.data.perIssue.every((v) => v.fixFrom === null));
    assert.equal(after.data.fixes.waiting, 0);
    assert.ok(!after.md.includes('(from '));
  });
}

test('reportCommand: waitingFixPr is asked only for this night\'s still_broken records without a fix result', async (t) => {
  const asked = [];
  const records = [
    ...RECORDS,
    record({ issue: 5, verdict: 'still_broken', gate: fixOf('no_fix', 1, null) }),
    record({ issue: 6, verdict: 'still_broken', nightId: OTHER_NIGHT }),
    record({ issue: 7, verdict: 'could_not_reproduce' }),
    record({ issue: 8, verdict: null }),
  ];
  const h = await harness(t, { records });
  const result = await h.run(['--night-id', NIGHT], {
    waitingFixPr: async (input) => {
      asked.push(input);
      return input.issue === 1 ? { nightId: 'trial-7', number: 77, url: WAITING_URL, outcome: 'updated' } : null;
    },
  });
  assert.equal(result.exitCode, 0);
  const ledgerRoot = h.at('runs', 'ledger');
  assert.deepEqual(asked.toSorted((a, b) => a.issue - b.issue), [1, 101].map((issue) => ({ ledgerRoot, issue, exceptNight: NIGHT })));
  assert.deepEqual(result.data.confirmed.map((v) => [v.issue, v.fixPr, v.fixFrom]), [[1, { number: 77, url: WAITING_URL }, 'trial-7']]);
  assert.ok(h.written(h.at('reports', 'morning-2026-12-21.md')).includes(' (from trial-7)'));
});

test('reportCommand defaults: a missing log exits 2 and writes nothing', async (t) => {
  const root = await realRoot(t);
  const { result, err } = await realRun(root, ['--night-id', 'night-none']);
  assert.deepEqual(result, { exitCode: 2, files: [], data: null });
  assert.ok(err.some((x) => x.includes('error: no log for night night-none')), JSON.stringify(err));
});

test('reportCommand defaults: --holdout scores once and keeps reports/holdout-score.json in the root', async (t) => {
  const root = await realRoot(t);
  const { result } = await realRun(root, ['--night-id', NIGHT, '--holdout']);
  assert.equal(result.exitCode, 0);
  assert.equal(result.data.accuracy.holdout.scored, 2);
  const kept = JSON.parse(await readFile(path.join(root, 'reports', 'holdout-score.json'), 'utf8'));
  assert.equal(kept.nightId, NIGHT);
  const again = await realRun(root, ['--night-id', NIGHT, '--holdout']);
  assert.equal(again.result.exitCode, 0);
  assert.deepEqual(again.result.data.accuracy.holdout, result.data.accuracy.holdout);
});

// ---------- the voice note ----------

const AUDIO_LABEL = 'Listen to this report (voice by ElevenLabs)';

test('reportCommand: with docs/morning-<date>.mp3 present, both HTML files show its player', async (t) => {
  const h = await harness(t);
  const asked = [];
  const result = await h.run(['--night-id', NIGHT], { fileExists: async (file) => { asked.push(file); return file === h.at('docs', 'morning-2026-12-21.mp3'); } });
  assert.equal(result.exitCode, 0);
  assert.ok(asked.includes(h.at('docs', 'morning-2026-12-21.mp3')), JSON.stringify(asked));
  const page = h.written(h.at('reports', 'morning-2026-12-21.html'));
  const pages = h.written(h.at('docs', 'index.html'));
  assert.equal(page, pages, 'both .html files are the same text');
  assert.ok(page.includes(AUDIO_LABEL));
  assert.match(page, /<audio\b[^>]*\bsrc="morning-2026-12-21\.mp3"/);
  assert.ok(!h.written(h.at('reports', 'morning-2026-12-21.md')).includes(AUDIO_LABEL), 'the Markdown has no player');
  assert.equal(result.files.length, 4, 'the audio file is not written');
  assert.ok(!h.writes.some((w) => w.file.endsWith('.mp3')));
});

test('reportCommand: without the mp3, or with another date\'s, there is no player', async (t) => {
  const h = await harness(t);
  for (const fileExists of [async () => false, async (file) => file === h.at('docs', 'morning-2026-12-22.mp3'), async (file) => file === h.at('reports', 'morning-2026-12-21.mp3')]) {
    const result = await h.run(['--night-id', NIGHT], { fileExists });
    assert.equal(result.exitCode, 0);
    for (const file of [h.at('reports', 'morning-2026-12-21.html'), h.at('docs', 'index.html')]) {
      const page = h.written(file);
      assert.ok(!page.includes('<audio') && !page.includes(AUDIO_LABEL), file);
    }
  }
});

test('reportCommand: the voice note follows the report date (an empty log is dated today)', async (t) => {
  const h = await harness(t, { logs: { [NIGHT]: '' } });
  const result = await h.run(['--night-id', NIGHT], { fileExists: async (file) => file === h.at('docs', 'morning-2026-12-23.mp3') });
  assert.equal(result.exitCode, 0);
  assert.match(h.written(h.at('docs', 'index.html')), /src="morning-2026-12-23\.mp3"/);
});

test('reportCommand defaults: a real docs/morning-<date>.mp3 under the root turns the player on', async (t) => {
  const root = await realRoot(t);
  const without = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(without.result.exitCode, 0);
  assert.ok(!(await readFile(path.join(root, 'docs', 'index.html'), 'utf8')).includes('<audio'));
  await writeFile(path.join(root, 'docs', 'morning-2026-12-21.mp3'), 'not really audio');
  const withIt = await realRun(root, ['--night-id', NIGHT]);
  assert.equal(withIt.result.exitCode, 0);
  const page = await readFile(path.join(root, 'reports', 'morning-2026-12-21.html'), 'utf8');
  assert.match(page, /<audio\b[^>]*\bsrc="morning-2026-12-21\.mp3"/);
  assert.equal(page, await readFile(path.join(root, 'docs', 'index.html'), 'utf8'));
});
