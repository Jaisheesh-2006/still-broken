import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SqliteWorkflowRunStore, createOmega, createWorkflowCheckpointer } from '@future-agi/omega-core';
import { REPORTER_SCHEMA, buildReporterPrompt, parseReporterAnswer } from '../agents/reporter.js';
import { renderHtml, renderMarkdown } from '../report/render.js';
import { MORNING_PASSES, parseNightLog, reportData } from '../report/report_data.js';
import { holdoutIssues, scoreNight } from '../report/score.js';
import { refusalsFileFor } from '../tools/hook_guard.js';
import { listRecords, nightLedgerDir, waitingFixPr } from '../tools/ledger.js';
import { isNightId } from '../tools/log.js';
import { runTirion } from '../tools/run_tirion.js';
import { threadIdFor } from '../workflow/issue_workflow.js';
import { stateFileFor } from '../workflow/night.js';
import { isEntryPoint, projectDirs } from './common.js';

const USAGE = 'usage: npm run report -- --night-id <id> [--holdout] [--words]';

/**
 * Parses `npm run report -- --night-id <id> [--holdout] [--words]`. Pure.
 * @param {string[]} argv
 * @returns {{ ok: true, options: { nightId: string, holdout: boolean, words: boolean } } | { ok: false, error: string }}
 *   ok false for a missing or invalid --night-id, an unknown flag or a positional argument.
 * @example parseReportArgs(['--night-id', 'night-2026-12-21', '--holdout'])  // → { ok: true, options: { nightId: 'night-2026-12-21', holdout: true, words: false } }
 */
export function parseReportArgs(argv) {
  const options = { nightId: null, holdout: false, words: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--holdout') options.holdout = true;
    else if (arg === '--words') options.words = true;
    else if (arg === '--night-id') {
      const value = argv[i + 1];
      if (!isNightId(value)) return { ok: false, error: `invalid --night-id: ${value}` };
      options.nightId = value;
      i += 1;
    } else return { ok: false, error: arg.startsWith('--') ? `unknown flag ${arg}` : `unexpected argument ${arg}` };
  }
  if (options.nightId === null) return { ok: false, error: '--night-id is required' };
  return { ok: true, options };
}

async function readTextOr(readText, file, fallback) {
  try {
    return await readText(file);
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

/** Omega's thread state per issue, read from the night's state file (a missing file gives {}). */
async function readOmegaStates(root, nightId, issues) {
  const file = stateFileFor(root, nightId);
  let store;
  try {
    store = await SqliteWorkflowRunStore.open(file);
  } catch {
    return {};
  }
  try {
    const checkpointer = createWorkflowCheckpointer({ store, durability: 'sync' });
    const app = createOmega({ journal: false });
    const states = {};
    for (const issue of issues) {
      const state = await app.getWorkflowState(threadIdFor(issue), { checkpointer });
      if (state) states[issue] = { status: state.status, error: state.error?.message ?? (typeof state.error === 'string' ? state.error : null) };
    }
    return states;
  } finally {
    await store.close?.();
  }
}

/**
 * The `npm run report` command: builds the morning report of one night from its evidence and writes
 * reports/morning-<date>.md, reports/morning-<date>.html, reports/morning-<date>.json (the report data) and
 * docs/index.html (the GitHub Pages copy). <date> is the night log's last line's UTC date (today when the log is empty).
 * When fileExists(<root>/docs/morning-<date>.mp3) is true, renderHtml gets voiceNote 'morning-<date>.mp3' (the HTML
 * shows its player; both .html files are the same text); otherwise voiceNote null.
 *
 * Steps: read runs/<nightId>.log (missing → exit 2 'error: no log for night <id>'), the night's ledger folder (listRecords of
 * `<root>/runs/ledger/<nightId>`), keeping
 * ONLY records whose nightId is this night (a record another night wrote, or one without a nightId, is left out of
 * the report data, the Omega-state lookup and the scores), the refusals file (refusalsFileFor), each morning pass's log
 * (runs/<nightId>-<pass>.log for every pass of MORNING_PASSES, as reportData's passLogs; a missing one is '', so its cost is
 * $0), and Omega's state for
 * issues of the log without a verdict from this night. For each of this night's still_broken records without a gate.fix,
 * waitingFixPr({ ledgerRoot: <root>/runs/ledger, issue, exceptNight: nightId }) gives reportData's waitingFixes, so a bug whose
 * fix PR another night opened still shows it. Accuracy: scoreNight({ ..., nightId }) on dev always; on the
 * holdout only with --holdout, and then in this order: a finished night (a 'night_stop' line), else exit 2 'error:
 * the holdout is scored only after a finished night'; every issue of holdoutIssues({ root, readText }) (numbers only)
 * has a record from this night, else exit 2 'error: night <id> has no verdict for holdout issues <the missing numbers
 * in holdoutIssues order, joined by ', '>'; then the score-once rule: reports/holdout-score.json keeps { nightId,
 * score }; a later run for the same night reuses it, and another night is refused ('error: the holdout was already
 * scored for night <id>'). A refusal writes nothing (no holdout-score.json, no report files). With --words the Reporter (runTirion role 'reporter', read-only, in <root>/.cache/work/reporter) words
 * the intro and replies; parseReporterAnswer fills in its placeholders and keeps only text that types no number or link. Env for --words:
 * TIRION_EXE, TIRION_SESSION_COST_CAP_USD, REPORTER_MODEL (else SCEPTIC_MODEL), TIRION_PROVIDER_PROFILE.
 *
 * @param {object} [input]
 * @param {string[]} [input.argv=process.argv.slice(2)]  @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {string} [input.root=process.cwd()]  @param {() => number} [input.now=Date.now]
 * @param {(line: string) => void} [input.print=console.log]  @param {(line: string) => void} [input.printError=console.error]
 * @param {(file: string) => Promise<string>} [input.readText]  @param {(file: string, text: string) => Promise<void>} [input.writeText]
 * @param {(root: string, nightId: string, issues: number[]) => Promise<object>} [input.readStates]
 * @param {typeof runTirion} [input.runTirion=runTirion]  @param {typeof listRecords} [input.listRecords=listRecords]
 * @param {typeof waitingFixPr} [input.waitingFixPr=waitingFixPr]
 * @param {(file: string) => Promise<boolean>} [input.fileExists]  Default: true when the file can be accessed.
 * @returns {Promise<{ exitCode: 0|2, files: string[], data: object|null }>}  files: the paths written (absolute).
 *   Prints one line per file written and 'report: <n> issues, <a> already fixed, <s> still broken'.
 * @example await reportCommand({ argv: ['--night-id', 'night-2026-12-21'] })  // → { exitCode: 0, files: [...4 paths], data: {...} }
 */
export async function reportCommand(input = {}) {
  const {
    argv = process.argv.slice(2), env = process.env, root = process.cwd(), now = Date.now, print = console.log,
    printError = console.error, readText = (file) => readFile(file, 'utf8'),
    writeText = async (file, text) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, 'utf8');
    },
    readStates = readOmegaStates, runTirion: run = runTirion, listRecords: list = listRecords, waitingFixPr: findWaiting = waitingFixPr,
    fileExists = (file) => access(file).then(() => true, () => false),
  } = input;
  const fail = (line) => {
    printError(line);
    return { exitCode: 2, files: [], data: null };
  };
  const parsed = parseReportArgs(argv);
  if (!parsed.ok) return fail(`${USAGE}\n${parsed.error}`);
  const { nightId, holdout, words } = parsed.options;
  const absRoot = path.resolve(root);
  const { runsDir, ledgerDir } = projectDirs(absRoot);
  const logText = await readTextOr(readText, path.join(runsDir, `${nightId}.log`), null);
  if (logText === null) return fail(`error: no log for night ${nightId}`);
  const records = (await list({ dir: nightLedgerDir(ledgerDir, nightId) })).filter((r) => r?.nightId === nightId);
  const { lines } = parseNightLog(logText);
  const finished = lines.some((l) => l.step === 'night_stop');
  const touched = [...new Set(lines.map((l) => l.issue).filter((n) => n !== null))];
  const withVerdict = new Set(records.filter((r) => r.verdict).map((r) => r.issue));
  const states = await readStates(absRoot, nightId, touched.filter((n) => !withVerdict.has(n)));
  const refusalsText = await readTextOr(readText, refusalsFileFor(absRoot, nightId), '');
  const passLogs = {};
  for (const pass of MORNING_PASSES) passLogs[pass] = await readTextOr(readText, path.join(runsDir, `${nightId}-${pass}.log`), '');

  let holdoutScore = null;
  if (holdout) {
    if (!finished) return fail('error: the holdout is scored only after a finished night');
    const have = new Set(records.map((r) => r.issue));
    const missing = (await holdoutIssues({ root: absRoot, readText })).filter((n) => !have.has(n));
    if (missing.length > 0) return fail(`error: night ${nightId} has no verdict for holdout issues ${missing.join(', ')}`);
    const savedFile = path.join(absRoot, 'reports', 'holdout-score.json');
    const saved = JSON.parse(await readTextOr(readText, savedFile, 'null'));
    if (saved && saved.nightId !== nightId) return fail(`error: the holdout was already scored for night ${saved.nightId}`);
    holdoutScore = saved?.score ?? null;
    if (!holdoutScore) {
      holdoutScore = (await scoreNight({ root: absRoot, records, nightId, holdout: true, readText })).holdout;
      await writeText(savedFile, `${JSON.stringify({ nightId, score: holdoutScore }, null, 2)}\n`);
    }
  }
  const dev = (await scoreNight({ root: absRoot, records, nightId, readText })).dev;
  const waitingFixes = {};
  for (const { issue } of records.filter((r) => r.verdict === 'still_broken' && !r.gate?.fix)) {
    const waiting = await findWaiting({ ledgerRoot: ledgerDir, issue, exceptNight: nightId });
    if (waiting) waitingFixes[issue] = waiting;
  }
  const data = reportData({ nightId, logText, records, states, refusalsText, score: { dev, holdout: holdoutScore }, waitingFixes, passLogs });

  let wording = null;
  if (words) {
    const cwd = path.join(absRoot, '.cache', 'work', 'reporter');
    await mkdir(cwd, { recursive: true });
    const result = await run({
      role: 'reporter', issue: 1, nightId, cwd, prompt: buildReporterPrompt({ data }), schema: REPORTER_SCHEMA,
      model: env.REPORTER_MODEL || env.SCEPTIC_MODEL, providerProfile: env.TIRION_PROVIDER_PROFILE || 'claude-plan',
      costCapUsd: Number(env.TIRION_SESSION_COST_CAP_USD), tirionExe: env.TIRION_EXE, timeoutSec: 300, maxRequests: 4,
    });
    const answer = parseReporterAnswer({ result, data });
    wording = answer.outcome === 'ok' ? { intro: answer.intro, replies: answer.replies } : null;
    print(`reporter: ${answer.outcome}${answer.rejected.length ? `, rejected ${answer.rejected.join(',')}` : ''}`);
  }
  const date = (data.endedAt ?? new Date(now()).toISOString()).slice(0, 10);
  const base = path.join(absRoot, 'reports', `morning-${date}`);
  const voice = `morning-${date}.mp3`;
  const voiceNote = (await fileExists(path.join(absRoot, 'docs', voice))) ? voice : null;
  const html = renderHtml({ data, words: wording, voiceNote });
  const outputs = [
    [`${base}.md`, renderMarkdown({ data, words: wording })], [`${base}.html`, html],
    [`${base}.json`, `${JSON.stringify(data, null, 2)}\n`], [path.join(absRoot, 'docs', 'index.html'), html],
  ];
  for (const [file, text] of outputs) {
    await writeText(file, text);
    print(`wrote ${file}`);
  }
  print(`report: ${data.issuesChecked} issues, ${data.verdictCounts.already_fixed} already fixed, ${data.verdictCounts.still_broken} still broken`);
  return { exitCode: 0, files: outputs.map(([file]) => file), data };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode } = await reportCommand();
  process.exitCode = exitCode;
}
