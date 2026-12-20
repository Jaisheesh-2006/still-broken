/** The verdict classes the report counts; 'no_verdict' is an issue the night touched without a final verdict. */
export const REPORT_VERDICTS = Object.freeze(['already_fixed', 'still_broken', 'duplicate', 'could_not_reproduce', 'no_verdict']);

const LINE = /^(\S+) {2}(#\d+|-) {2}(\S+) {2}(.*) {2}\$(\d+\.\d{4})$/;
const UPSTREAM = 'https://github.com/iamkun/dayjs/issues';

/**
 * Splits a night log into its lines' fields. Pure. A line that doesn't have the log's shape is skipped and counted.
 * @param {string} text
 * @returns {{ lines: Array<{ at: string, issue: number|null, step: string, result: string, costUsd: number }>, unreadable: number }}
 * @example parseNightLog('2026-12-21T01:00:00Z  #929  judge  still_broken fails_today  $0.0000\n')
 *   // → { lines: [{ at: '2026-12-21T01:00:00Z', issue: 929, step: 'judge', result: 'still_broken fails_today', costUsd: 0 }], unreadable: 0 }
 */
export function parseNightLog(text) {
  const lines = [];
  let unreadable = 0;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    const match = LINE.exec(raw.replace(/\r$/, ''));
    if (!match) {
      unreadable += 1;
      continue;
    }
    lines.push({
      at: match[1], issue: match[2] === '-' ? null : Number(match[2].slice(1)), step: match[3], result: match[4],
      costUsd: Number(match[5]),
    });
  }
  return { lines, unreadable };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const runsOf = (record) => (Array.isArray(record?.runs) ? record.runs.filter(isObject) : []);

/**
 * The ready-to-paste reply for the maintainer, written by code from the record's facts (the Reporter may reword it;
 * its numbers must still come from here). Pure.
 * @param {object} record  A ledger record (verdict, reason, versions, tz, duplicateOf, gate).
 * @returns {string}  One paragraph, by verdict:
 *   already_fixed: 'This no longer reproduces: a test written from this report fails on dayjs <reported> and passes on
 *     <fix> and later (today <latest>)<zone>. Regression test: <test PR url>. It looks safe to close.'
 *   still_broken: 'This still reproduces on dayjs <latest><zone>: a test written from this report fails there.
 *     Reproducing test: <test PR url>.'
 *   duplicate: 'This looks like a duplicate of #<duplicateOf>: both fail the same way.' ('#unknown' when duplicateOf
 *     is missing)
 *   could_not_reproduce: 'We could not reproduce this on dayjs <reported> or <latest> (<reason>). More detail on the
 *     input and the expected output would help.'
 *   null: '' (no reply).
 *   <zone> is ' in the time zone <tz>' when tz is set and not 'UTC', else ''. A missing PR gives 'not opened'; a missing
 *   version gives 'unknown'.
 * @example replyFor({ verdict: 'still_broken', versions: { latest: '1.11.13' }, tz: 'UTC', gate: { testPr: { url: 'u' } } })
 *   // → 'This still reproduces on dayjs 1.11.13: a test written from this report fails there. Reproducing test: u.'
 */
export function replyFor(record) {
  const v = record?.versions ?? {};
  const known = (x) => (typeof x === 'string' && x !== '' ? x : 'unknown');
  const zone = typeof record?.tz === 'string' && record.tz !== '' && record.tz !== 'UTC' ? ` in the time zone ${record.tz}` : '';
  const pr = typeof record?.gate?.testPr?.url === 'string' ? record.gate.testPr.url : 'not opened';
  switch (record?.verdict) {
    case 'already_fixed':
      return `This no longer reproduces: a test written from this report fails on dayjs ${known(v.reported)} and passes on `
        + `${known(v.fix)} and later (today ${known(v.latest)})${zone}. Regression test: ${pr}. It looks safe to close.`;
    case 'still_broken':
      return `This still reproduces on dayjs ${known(v.latest)}${zone}: a test written from this report fails there. Reproducing test: ${pr}.`;
    case 'duplicate':
      return `This looks like a duplicate of #${record.duplicateOf ?? 'unknown'}: both fail the same way.`;
    case 'could_not_reproduce':
      return `We could not reproduce this on dayjs ${known(v.reported)} or ${known(v.latest)} (${record.reason || 'no reason recorded'}). `
        + 'More detail on the input and the expected output would help.';
    default:
      return '';
  }
}

function issueView(record) {
  const gate = isObject(record.gate) ? record.gate : {};
  return {
    issue: record.issue, title: String(record.title ?? ''), url: `${UPSTREAM}/${record.issue}`,
    verdict: record.verdict ?? null, reason: String(record.reason ?? ''),
    versions: { reported: record.versions?.reported ?? null, latest: record.versions?.latest ?? null, fix: record.versions?.fix ?? null },
    commit: record.commit ?? null, tz: record.tz ?? null, proofFile: record.proofFile ?? null,
    testPr: isObject(gate.testPr) ? { number: gate.testPr.number ?? null, url: gate.testPr.url ?? null } : null,
    gate: isObject(gate.sonar) ? { outcome: gate.sonar.outcome ?? null, reason: gate.sonar.reason ?? null } : null,
    gateMode: gate.mode === 'skipped' ? 'skipped' : (isObject(gate.sonar) ? 'sonar' : 'none'),
    merge: isObject(gate.merge) ? { outcome: gate.merge.outcome ?? null, reason: gate.merge.reason ?? null } : null,
    fixPr: isObject(gate.fix?.pr) ? { number: gate.fix.pr.number ?? null, url: gate.fix.pr.url ?? null } : null,
    fixOutcome: isObject(gate.fix) ? String(gate.fix.outcome ?? '') : null,
    costUsd: typeof record.costUsd === 'number' ? record.costUsd : 0,
    reply: replyFor(record),
  };
}

const round4 = (n) => Math.round(n * 10_000) / 10_000;

/**
 * Every number of the morning report, computed by code from the night's evidence (the Reporter words, never counts).
 * Pure.
 *
 * Which issues: every issue named on a line of this night's log ('#<n>'). Their ledger records come from `records`
 * (a record of another issue is ignored); an issue with no record, or a record with verdict null, is 'no_verdict'.
 *
 * @param {object} input
 * @param {string} input.nightId
 * @param {string} input.logText  runs/<nightId>.log.
 * @param {object[]} input.records  Ledger records (any issues).
 * @param {Record<string, { status: string, error?: string|null }>} [input.states={}]  Omega thread state per issue
 *   number, for issues without a final record (the workflow failed, so the Clerk never wrote one).
 * @param {string} [input.refusalsText='']  runs/refusals/<nightId>.jsonl: one JSON object per blocked edit.
 * @param {{ dev: object|null, holdout: object|null }|null} [input.score=null]  scoreNight's result.
 * @returns {object} Plain JSON:
 *   { nightId, startedAt, endedAt (first and last line's time, null for an empty log), finished (a 'night_stop' line
 *     exists), stopLine (its result, or null), hours (endedAt - startedAt in hours, 2 decimals, 0 when empty),
 *     issuesChecked (issues in the log), verdictCounts: { already_fixed, still_broken, duplicate,
 *     could_not_reproduce, no_verdict },
 *     closeNow: issue views with verdict already_fixed, by issue; confirmed: still_broken views, by issue;
 *     perIssue: every issue's view, by issue (view: issue, title, url, verdict, reason, versions, commit, tz,
 *       proofFile, testPr, gate, gateMode, merge, fixPr, fixOutcome, costUsd, reply = replyFor(record));
 *     accuracy: { dev: score.dev ?? null, holdout: score.holdout ?? null },
 *     sonar: { testsGated (records with a gate run whose outcome is not 'skipped'), rejectedTests (gate runs with
 *       outcome 'failed' or 'timeout', over every attempt; 'passed' and 'skipped' are not rejections), rejectedRules
 *       (rule → count, from those runs' rules arrays), ungated (verdicts whose gate.mode is 'skipped') },
 *     editsBlocked (readable lines of refusalsText), editsBlockedByRule (rule → count),
 *     fixes: { opened (fix PRs), waiting (fix PRs whose fixOutcome is 'opened' or 'updated'), rejected (fixOutcome
 *       'gate_failed' or 'refused') },
 *     alreadyKnew: { checked (records with a failingLine and gate.alreadyKnew set), knew (alreadyKnew true),
 *       notChecked (confirmed bugs without that) },
 *     coverage: { prs (records with gate.coverage.change a number), change (their sum, 2 decimals) },
 *     costUsd (sum of the log's cost column, 4 decimals), restarts (night_start lines - 1, at least 0),
 *     honesty: { vetoes: [{ issue, attempt, reason }] (runs of kind 'attempt' with sceptic.veto true),
 *       notRun: [{ issue, note }] (each record's runs of kind 'level' note, and runs with outcome 'install_failed'),
 *       failedWorkflows: [{ issue, status, error }] (issues without a record verdict whose state is 'failed',
 *         'refused' or missing), unreadableLogLines } }
 * @throws {TypeError} when logText is not a string or records is not an array.
 * @example reportData({ nightId: 'night-2026-12-21', logText, records })
 *   // → { nightId: 'night-2026-12-21', issuesChecked: 2, verdictCounts: { already_fixed: 1, still_broken: 1, ... }, closeNow: [{ issue: 1272, ... }], ... }
 */
export function reportData(input) {
  const { nightId, logText, records, states = {}, refusalsText = '', score = null } = input ?? {};
  if (typeof logText !== 'string') throw new TypeError('logText must be a string');
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const { lines, unreadable } = parseNightLog(logText);
  const touched = [...new Set(lines.map((l) => l.issue).filter((n) => n !== null))].sort((a, b) => a - b);
  const byIssue = new Map(records.filter(isObject).map((r) => [r.issue, r]));
  const views = touched.map((issue) => issueView(byIssue.get(issue) ?? { issue, verdict: null }));
  const verdictCounts = Object.fromEntries(REPORT_VERDICTS.map((v) => [v, 0]));
  for (const view of views) verdictCounts[REPORT_VERDICTS.includes(view.verdict) ? view.verdict : 'no_verdict'] += 1;

  const nightRecords = touched.map((issue) => byIssue.get(issue)).filter(Boolean);
  const gateRuns = nightRecords.flatMap((r) => runsOf(r).filter((run) => run.kind === 'gate' && run.outcome !== 'skipped'));
  const rejected = gateRuns.filter((g) => g.outcome === 'failed' || g.outcome === 'timeout');
  const rejectedRules = {};
  for (const run of rejected) {
    for (const rule of Array.isArray(run.rules) ? run.rules : []) rejectedRules[rule] = (rejectedRules[rule] ?? 0) + 1;
  }
  const refusals = String(refusalsText).split(/\r?\n/).flatMap((line) => {
    if (line.trim() === '') return [];
    try {
      const parsed = JSON.parse(line);
      return isObject(parsed) ? [parsed] : [];
    } catch {
      return [];
    }
  });
  const editsBlockedByRule = {};
  for (const r of refusals) for (const rule of Array.isArray(r.rules) ? r.rules : []) editsBlockedByRule[rule] = (editsBlockedByRule[rule] ?? 0) + 1;

  const confirmed = views.filter((v) => v.verdict === 'still_broken');
  const knewChecked = nightRecords.filter((r) => r.failingLine && typeof r.gate?.alreadyKnew === 'boolean');
  const coverageRecords = nightRecords.filter((r) => typeof r.gate?.coverage?.change === 'number');
  const fixViews = views.filter((v) => v.fixOutcome !== null && v.fixOutcome !== '');
  const starts = lines.filter((l) => l.step === 'night_start').length;
  const stop = [...lines].reverse().find((l) => l.step === 'night_stop') ?? null;
  const startedAt = lines[0]?.at ?? null;
  const endedAt = lines.at(-1)?.at ?? null;
  const hours = startedAt && endedAt ? Math.round(((Date.parse(endedAt) - Date.parse(startedAt)) / 3_600_000) * 100) / 100 : 0;

  return {
    nightId: nightId ?? null, startedAt, endedAt, finished: stop !== null, stopLine: stop?.result ?? null,
    hours: Number.isFinite(hours) ? hours : 0, issuesChecked: touched.length, verdictCounts,
    closeNow: views.filter((v) => v.verdict === 'already_fixed'), confirmed, perIssue: views,
    accuracy: { dev: score?.dev ?? null, holdout: score?.holdout ?? null },
    sonar: {
      testsGated: nightRecords.filter((r) => runsOf(r).some((run) => run.kind === 'gate' && run.outcome !== 'skipped')).length,
      rejectedTests: rejected.length, rejectedRules,
      ungated: views.filter((v) => v.verdict && v.gateMode === 'skipped').length,
    },
    editsBlocked: refusals.length, editsBlockedByRule,
    fixes: {
      opened: fixViews.filter((v) => v.fixPr).length,
      waiting: fixViews.filter((v) => v.fixOutcome === 'opened' || v.fixOutcome === 'updated').length,
      rejected: fixViews.filter((v) => v.fixOutcome === 'gate_failed' || v.fixOutcome === 'refused').length,
    },
    alreadyKnew: {
      checked: knewChecked.length, knew: knewChecked.filter((r) => r.gate.alreadyKnew === true).length,
      notChecked: confirmed.length - knewChecked.filter((r) => r.verdict === 'still_broken').length,
    },
    coverage: {
      prs: coverageRecords.length,
      change: Math.round(coverageRecords.reduce((sum, r) => sum + r.gate.coverage.change, 0) * 100) / 100,
    },
    costUsd: round4(lines.reduce((sum, l) => sum + l.costUsd, 0)), restarts: Math.max(0, starts - 1),
    honesty: {
      vetoes: nightRecords.flatMap((r) => runsOf(r).filter((run) => run.kind === 'attempt' && run.sceptic?.veto === true)
        .map((run) => ({ issue: r.issue, attempt: run.attempt ?? null, reason: String(run.sceptic.reason ?? '') }))),
      notRun: nightRecords.flatMap((r) => runsOf(r).flatMap((run) => {
        if (run.kind === 'level') return [{ issue: r.issue, note: String(run.note ?? '') }];
        if (run.outcome === 'install_failed') return [{ issue: r.issue, note: `install_failed ${run.version ?? ''}`.trim() }];
        return [];
      })),
      failedWorkflows: touched.filter((issue) => !byIssue.get(issue)?.verdict).flatMap((issue) => {
        const state = states[issue] ?? states[String(issue)];
        if (state && !['failed', 'refused'].includes(state.status)) return [];
        return [{ issue, status: state?.status ?? 'no_state', error: state?.error ?? null }];
      }),
      unreadableLogLines: unreadable,
    },
  };
}
