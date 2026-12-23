import { mistakenReportReason } from '../tools/ledger.js';

/** The verdict classes the report counts; 'no_verdict' is an issue the night touched without a final verdict. */
export const REPORT_VERDICTS = Object.freeze(['already_fixed', 'still_broken', 'duplicate', 'could_not_reproduce', 'no_verdict']);

/**
 * The morning passes whose cost the report shows, in their run order: runs/<nightId>-<pass>.log of the duplicate check, the
 * Fixer and the bisect (morning_pass.js's pass names).
 */
export const MORNING_PASSES = Object.freeze(['dup', 'fix', 'bisect']);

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

/** The reasons that mean SonarQube or the CI never answered in time: not a rejection. */
const FIX_TIMEOUTS = new Set(['sonar_timeout', 'ci_timeout']);

/**
 * A record's reason as a maintainer can read it. Pure.
 * @param {string|null|undefined} reason
 * @returns {string} 'our quality check timed out before it could judge the test' for 'sonar_timeout' and the older
 *   'sonar_rejected:timeout'; 'no reason recorded' for '', null and undefined; every other reason as it is.
 */
export function plainReason(reason) {
  if (reason === 'sonar_timeout' || reason === 'sonar_rejected:timeout') return 'our quality check timed out before it could judge the test';
  return reason || 'no reason recorded';
}

/**
 * A commit as the report writes it. Pure.
 * @param {string} commit
 * @returns {string} The first 10 characters of a full 40-character hash; any other text as it is.
 */
export function shortCommit(commit) {
  return /^[0-9a-f]{40}$/i.test(commit) ? commit.slice(0, 10) : commit;
}

/**
 * The ready-to-paste reply for the maintainer, written by code from the record's facts (the Reporter may reword it;
 * its numbers must still come from here). Pure.
 * @param {object} record  A ledger record (verdict, reason, versions, tz, commit, sameFixAs, duplicateOf, gate).
 * @returns {string}  One paragraph, by verdict:
 *   already_fixed: 'This no longer reproduces: a test written from this report fails on dayjs <reported> and passes on
 *     <fix> and later (today <latest>)<zone>.<commit><same fix> Regression test: <test PR url>. It looks safe to close.'
 *     <commit> is ' Fixed by commit <shortCommit(commit)>.' when the record names one, <same fix> ' It is the same fix as
 *     #<sameFixAs>.' when sameFixAs is set, else ''.
 *   still_broken: 'This still reproduces on dayjs <latest><zone>: a test written from this report fails there.
 *     Reproducing test: <test PR url>.'
 *   duplicate: 'This looks like a duplicate of #<duplicateOf>: both fail the same way.' ('#unknown' when duplicateOf
 *     is missing)
 *   could_not_reproduce: 'We could not reproduce this on dayjs <reported> or <latest> (<reason>). More detail on the
 *     input and the expected output would help.' (<reason>: 'our quality check timed out before it could judge the test' for
 *     'sonar_timeout' and the older 'sonar_rejected:timeout'; 'no reason recorded' for '')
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
  const commit = typeof record?.commit === 'string' && record.commit !== '' ? ` Fixed by commit ${shortCommit(record.commit)}.` : '';
  const sameFix = record?.sameFixAs ? ` It is the same fix as #${record.sameFixAs}.` : '';
  switch (record?.verdict) {
    case 'already_fixed':
      return `This no longer reproduces: a test written from this report fails on dayjs ${known(v.reported)} and passes on `
        + `${known(v.fix)} and later (today ${known(v.latest)})${zone}.${commit}${sameFix} Regression test: ${pr}. It looks safe to close.`;
    case 'still_broken':
      return `This still reproduces on dayjs ${known(v.latest)}${zone}: a test written from this report fails there. Reproducing test: ${pr}.`;
    case 'duplicate':
      return `This looks like a duplicate of #${record.duplicateOf ?? 'unknown'}: both fail the same way.`;
    case 'could_not_reproduce':
      return `We could not reproduce this on dayjs ${known(v.reported)} or ${known(v.latest)} (${plainReason(record.reason)}). `
        + 'More detail on the input and the expected output would help.';
    default:
      return '';
  }
}

const nullableText = (v) => (typeof v === 'string' ? v : null);

/** A fix record's failed gate conditions, { metric, actual, threshold }; entries without a metric are dropped. */
function conditionsOf(fix) {
  if (!isObject(fix) || !Array.isArray(fix.conditions)) return [];
  return fix.conditions.filter((c) => isObject(c) && typeof c.metric === 'string' && c.metric !== '')
    .map((c) => ({ metric: c.metric, actual: nullableText(c.actual), threshold: nullableText(c.threshold) }));
}

/** waiting: another night's fix PR for the issue, shown only when this night confirmed the bug and has no fix result itself. */
function issueView(record, waiting) {
  const gate = isObject(record.gate) ? record.gate : {};
  const other = isObject(waiting) && record.verdict === 'still_broken' && !isObject(gate.fix) ? waiting : null;
  const fixPr = other ?? gate.fix?.pr;
  return {
    issue: record.issue, title: String(record.title ?? ''), url: `${UPSTREAM}/${record.issue}`,
    verdict: record.verdict ?? null, reason: String(record.reason ?? ''),
    versions: { reported: record.versions?.reported ?? null, latest: record.versions?.latest ?? null, fix: record.versions?.fix ?? null },
    commit: record.commit ?? null, sameFixAs: record.sameFixAs ?? null, duplicateOf: record.duplicateOf ?? null, tz: record.tz ?? null, proofFile: record.proofFile ?? null,
    testPr: isObject(gate.testPr) ? { number: gate.testPr.number ?? null, url: gate.testPr.url ?? null } : null,
    gate: isObject(gate.sonar) ? { outcome: gate.sonar.outcome ?? null, reason: gate.sonar.reason ?? null } : null,
    gateMode: gate.mode === 'skipped' ? 'skipped' : (isObject(gate.sonar) ? 'sonar' : 'none'),
    merge: isObject(gate.merge) ? { outcome: gate.merge.outcome ?? null, reason: gate.merge.reason ?? null } : null,
    fixPr: isObject(fixPr) ? { number: fixPr.number ?? null, url: fixPr.url ?? null } : null, fixFrom: other?.nightId ?? null,
    fixOutcome: isObject(gate.fix) ? String(gate.fix.outcome ?? '') : null,
    fixReason: isObject(gate.fix) && typeof gate.fix.reason === 'string' ? gate.fix.reason : null,
    fixConditions: conditionsOf(gate.fix),
    recheckOf: typeof record.recheckOf === 'string' ? record.recheckOf : null,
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
 * @param {Partial<Record<'dup'|'fix'|'bisect', string>>} [input.passLogs={}]  The text of each morning pass's log
 *   (runs/<nightId>-<pass>.log, MORNING_PASSES). A missing entry, or one that is not a string, counts as '' (no pass run:
 *   $0, never an error).
 * @param {Record<string, { nightId: string, number: number, url: string|null }>} [input.waitingFixes={}]  Per issue number, the
 *   fix PR another night opened that still waits (ledger.js's waitingFixPr). Used only for an issue whose record is
 *   still_broken and has no gate.fix of its own: its view then has fixPr = that PR's { number, url } and fixFrom = that night;
 *   fixOutcome and fixReason stay null, because this night's Fixer did nothing. Every other view has fixFrom null.
 * @returns {object} Plain JSON:
 *   { nightId, startedAt, endedAt (first and last line's time, null for an empty log), finished (a 'night_stop' line
 *     exists), stopLine (its result, or null), hours (endedAt - startedAt in hours, 2 decimals, 0 when empty),
 *     issuesChecked (issues in the log), verdictCounts: { already_fixed, still_broken, duplicate,
 *     could_not_reproduce, no_verdict },
 *     closeNow: issue views with verdict already_fixed, by issue; confirmed: still_broken views, by issue;
 *     needsHuman: [{ issue, title, url, reason }] by issue: the confirmed issues whose report the Sceptic flagged as mistaken
 *       (ledger.js's mistakenReportReason of the record, which is the reason). They stay in confirmed and in the counts;
 *     perIssue: every issue's view, by issue (view: issue, title, url, verdict, reason, versions, commit, sameFixAs, duplicateOf, tz,
 *       proofFile, testPr, gate, gateMode, merge, fixPr, fixFrom, fixOutcome, fixReason, fixConditions, recheckOf, costUsd,
 *       reply = replyFor(record); fixConditions: gate.fix.conditions, the fix's failed SonarQube gate conditions, as
 *       [{ metric, actual, threshold }] (actual and threshold null when not strings; entries without a non-empty string
 *       metric dropped; [] when there are none or the record has no gate.fix));
 *     accuracy: { dev: score.dev ?? null, holdout: score.holdout ?? null },
 *     sonar: { testsGated (records with a gate run whose outcome is not 'skipped'), rejectedTests (gate runs with
 *       outcome 'failed', over every attempt; 'passed', 'skipped' and 'timeout' are not rejections), rejectedRules
 *       (rule → count, from those runs' rules arrays), timeouts (gate runs with outcome 'timeout': SonarQube never judged
 *       the test), ungated (verdicts whose gate.mode is 'skipped') },
 *     editsBlocked (readable lines of refusalsText), editsBlockedByRule (rule → count),
 *     fixes: { opened (this night's own fix PRs), waiting (fix PRs whose fixOutcome is 'opened' or 'updated', plus those with
 *       fixFrom set: another night's, still waiting), rejected (fixOutcome
 *       'refused', or 'gate_failed' for a reason other than a timeout), timedOut (fixOutcome 'gate_failed' with fixReason
 *       'sonar_timeout' or 'ci_timeout') },
 *     duplicates: the views with verdict duplicate, by issue;
 *     duplicateCheck: { pairs (runs of kind 'duplicate_check'), same (same true), different (same false), notChecked:
 *       [{ issue, with, reason }] (same null) },
 *     rechecks: { from: distinct recheckOf nights, sorted, checked (records with recheckOf set), resolved (of those, a
 *       verdict other than could_not_reproduce and null), issues: [{ issue, from, verdict }] by issue },
 *     alreadyKnew: { checked (records with a failingLine and gate.alreadyKnew set), knew (alreadyKnew true),
 *       notChecked (confirmed bugs without that) },
 *     coverage: { prs (records with gate.coverage.change a number), change (their sum, 2 decimals) },
 *     costUsd (sum of the night log's cost column, 4 decimals: the night alone),
 *     costs: { night (= costUsd), dup, fix, bisect (each the sum of the cost column of passLogs[<pass>], 4 decimals; 0
 *       without one), total (the sum of the four, 4 decimals) },
 *     restarts (night_start lines - 1, at least 0),
 *     honesty: { vetoes: [{ issue, attempt, reason }] (runs of kind 'attempt' with sceptic.veto true),
 *       gateTimeouts: [{ issue, attempt }] (the gate runs counted in sonar.timeouts),
 *       notRun: [{ issue, note }] (the note of an already_fixed record's runs of kind 'level' with level
 *         'version': it names no commit; and runs with outcome 'install_failed'),
 *       failedWorkflows: [{ issue, status, error }] (issues without a record verdict whose state is 'failed',
 *         'refused' or missing), unreadableLogLines } }
 * @throws {TypeError} when logText is not a string or records is not an array.
 * @example reportData({ nightId: 'night-2026-12-21', logText, records })
 *   // → { nightId: 'night-2026-12-21', issuesChecked: 2, verdictCounts: { already_fixed: 1, still_broken: 1, ... }, closeNow: [{ issue: 1272, ... }], ... }
 */
export function reportData(input) {
  const { nightId, logText, records, states = {}, refusalsText = '', score = null, waitingFixes = {}, passLogs = {} } = input ?? {};
  if (typeof logText !== 'string') throw new TypeError('logText must be a string');
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const { lines, unreadable } = parseNightLog(logText);
  const touched = [...new Set(lines.map((l) => l.issue).filter((n) => n !== null))].sort((a, b) => a - b);
  const byIssue = new Map(records.filter(isObject).map((r) => [r.issue, r]));
  const views = touched.map((issue) => issueView(byIssue.get(issue) ?? { issue, verdict: null }, waitingFixes[issue]));
  const verdictCounts = Object.fromEntries(REPORT_VERDICTS.map((v) => [v, 0]));
  for (const view of views) verdictCounts[REPORT_VERDICTS.includes(view.verdict) ? view.verdict : 'no_verdict'] += 1;

  const nightRecords = touched.map((issue) => byIssue.get(issue)).filter(Boolean);
  const gateRuns = nightRecords.flatMap((r) => runsOf(r).filter((run) => run.kind === 'gate' && run.outcome !== 'skipped'));
  const rejected = gateRuns.filter((g) => g.outcome === 'failed');
  const gateTimeouts = nightRecords.flatMap((r) => runsOf(r).filter((run) => run.kind === 'gate' && run.outcome === 'timeout')
    .map((run) => ({ issue: r.issue, attempt: run.attempt ?? null })));
  const rechecked = views.filter((v) => v.recheckOf !== null);
  const pairs = nightRecords.flatMap((r) => runsOf(r).filter((run) => run.kind === 'duplicate_check').map((run) => ({ ...run, issue: r.issue })));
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
  const logCost = (text) => parseNightLog(text).lines.reduce((sum, l) => sum + l.costUsd, 0);
  const nightCost = lines.reduce((sum, l) => sum + l.costUsd, 0);
  const passCosts = Object.fromEntries(MORNING_PASSES.map((pass) => [pass, logCost(typeof passLogs?.[pass] === 'string' ? passLogs[pass] : '')]));
  const costs = {
    night: round4(nightCost), ...Object.fromEntries(Object.entries(passCosts).map(([k, v]) => [k, round4(v)])),
    total: round4(nightCost + Object.values(passCosts).reduce((sum, v) => sum + v, 0)),
  };
  const hours = startedAt && endedAt ? Math.round(((Date.parse(endedAt) - Date.parse(startedAt)) / 3_600_000) * 100) / 100 : 0;

  return {
    nightId: nightId ?? null, startedAt, endedAt, finished: stop !== null, stopLine: stop?.result ?? null,
    hours: Number.isFinite(hours) ? hours : 0, issuesChecked: touched.length, verdictCounts,
    closeNow: views.filter((v) => v.verdict === 'already_fixed'), confirmed,
    needsHuman: confirmed.map(({ issue, title, url }) => ({ issue, title, url, reason: mistakenReportReason(byIssue.get(issue)) }))
      .filter((v) => v.reason !== null),
    perIssue: views,
    accuracy: { dev: score?.dev ?? null, holdout: score?.holdout ?? null },
    sonar: {
      testsGated: nightRecords.filter((r) => runsOf(r).some((run) => run.kind === 'gate' && run.outcome !== 'skipped')).length,
      rejectedTests: rejected.length, rejectedRules, timeouts: gateTimeouts.length,
      ungated: views.filter((v) => v.verdict && v.gateMode === 'skipped').length,
    },
    editsBlocked: refusals.length, editsBlockedByRule,
    fixes: {
      opened: fixViews.filter((v) => v.fixPr).length,
      waiting: views.filter((v) => v.fixFrom !== null || v.fixOutcome === 'opened' || v.fixOutcome === 'updated').length,
      rejected: fixViews.filter((v) => v.fixOutcome === 'refused' || (v.fixOutcome === 'gate_failed' && !FIX_TIMEOUTS.has(v.fixReason))).length,
      timedOut: fixViews.filter((v) => v.fixOutcome === 'gate_failed' && FIX_TIMEOUTS.has(v.fixReason)).length,
    },
    duplicates: views.filter((v) => v.verdict === 'duplicate'),
    duplicateCheck: {
      pairs: pairs.length, same: pairs.filter((p) => p.same === true).length, different: pairs.filter((p) => p.same === false).length,
      notChecked: pairs.filter((p) => typeof p.same !== 'boolean').map((p) => ({ issue: p.issue, with: p.with ?? null, reason: String(p.reason ?? '') })),
    },
    rechecks: {
      from: [...new Set(rechecked.map((v) => v.recheckOf))].sort((a, b) => a.localeCompare(b)), checked: rechecked.length,
      resolved: rechecked.filter((v) => v.verdict !== null && v.verdict !== 'could_not_reproduce').length,
      issues: rechecked.map((v) => ({ issue: v.issue, from: v.recheckOf, verdict: v.verdict })),
    },
    alreadyKnew: {
      checked: knewChecked.length, knew: knewChecked.filter((r) => r.gate.alreadyKnew === true).length,
      notChecked: confirmed.length - knewChecked.filter((r) => r.verdict === 'still_broken').length,
    },
    coverage: {
      prs: coverageRecords.length,
      change: Math.round(coverageRecords.reduce((sum, r) => sum + r.gate.coverage.change, 0) * 100) / 100,
    },
    costUsd: costs.night, costs, restarts: Math.max(0, starts - 1),
    honesty: {
      vetoes: nightRecords.flatMap((r) => runsOf(r).filter((run) => run.kind === 'attempt' && run.sceptic?.veto === true)
        .map((run) => ({ issue: r.issue, attempt: run.attempt ?? null, reason: String(run.sceptic.reason ?? '') }))),
      gateTimeouts,
      notRun: nightRecords.flatMap((r) => runsOf(r).flatMap((run) => {
        if (run.kind === 'level' && (run.level !== 'version' || r.verdict !== 'already_fixed')) return [];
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
