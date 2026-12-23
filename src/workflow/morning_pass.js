import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { SqliteWorkflowRunStore, createOmega, createWorkflowCheckpointer } from '@future-agi/omega-core';
import { projectDirs } from '../cli/common.js';
import { auditDir } from '../cli/verify_log.js';
import { auditKey as checkAuditKey, openAuditChain, takeLock } from '../tools/audit_chain.js';
import { budgetStop } from '../tools/budget.js';
import { appendLog, isNightId } from '../tools/log.js';
import { createNightLog, createStepEventHandler } from './events.js';
import { FINISHED_STATUSES, NIGHT_LOCK, STATE_DIR, costFromLog, squareLogWithChain } from './night.js';

const PASS_NAME = /^[a-z]{2,8}$/;

/** The most retry threads one item may get (`<threadId>-retry-1` to `-retry-9`), so a retry number is one digit. */
export const MAX_PASS_RETRIES = 9;

/** The newest thread of an item: `<threadId>`, then `<threadId>-retry-<k>` for k = 1, 2, ... while one exists. */
async function newestThread(app, checkpointer, threadId) {
  let current = { threadId, retry: 0, state: await app.getWorkflowState(threadId, { checkpointer }) };
  while (current.state && current.retry < MAX_PASS_RETRIES) {
    const next = `${threadId}-retry-${current.retry + 1}`;
    const state = await app.getWorkflowState(next, { checkpointer });
    if (!state) break;
    current = { threadId: next, retry: current.retry + 1, state };
  }
  return current;
}

const REAL_DEPS = {
  readText: (file) => readFile(file, 'utf8'), takeLock, openAuditChain, appendLog, createOmega, createWorkflowCheckpointer,
  openStore: (file) => SqliteWorkflowRunStore.open(file),
};

async function readTextOr(readText, file) {
  try {
    return await readText(file);
  } catch (error) {
    if (error.code === 'ENOENT') return '';
    throw error;
  }
}

/** The inputs whose absence would only show once the pass had started writing. */
function checkRunInput({ workflow, startLine, auditKey: key, skip, retryFailed }) {
  if (workflow === null || typeof workflow !== 'object') throw new TypeError('workflow must be a workflow');
  if (retryFailed !== undefined && typeof retryFailed !== 'boolean') throw new TypeError('retryFailed must be a boolean');
  if (typeof startLine !== 'string') throw new TypeError('startLine must be a string');
  if (skip !== undefined && typeof skip !== 'function') throw new TypeError('skip must be a function');
  checkAuditKey(key);
}

function checkInput(input) {
  const { nightId, pass, root, items, budgetUsd } = input ?? {};
  if (typeof pass !== 'string' || !PASS_NAME.test(pass)) throw new TypeError('pass must be 2 to 8 lower-case letters');
  if (!isNightId(nightId) || !isNightId(`${nightId}-${pass}`)) throw new TypeError(`invalid nightId: ${nightId}`);
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('root must be an absolute path');
  if (budgetUsd !== null && !(typeof budgetUsd === 'number' && Number.isFinite(budgetUsd) && budgetUsd > 0)) {
    throw new TypeError('budgetUsd must be a positive finite number or null');
  }
  const ok = (i) => i !== null && typeof i === 'object' && typeof i.threadId === 'string' && i.threadId !== ''
    && Number.isInteger(i.issue) && i.issue > 0 && i.input !== null && typeof i.input === 'object';
  if (!Array.isArray(items) || !items.every(ok)) throw new TypeError('items must be an array of { threadId, issue, input }');
  checkRunInput(input);
}

/** Closes the store, the chain and the lock, in that order, whatever fails on the way. */
async function closeAll(store, chain, lock) {
  try {
    await store?.close?.();
  } catch {
    // A failing store close must not keep the locks.
  } finally {
    try {
      await chain?.close();
    } finally {
      await lock.release();
    }
  }
}

/**
 * One pass over a finished night's results, the morning after (the Fixer, the duplicate check, the bisect): runs one Omega
 * workflow per item, restart-safe like the night, under the machine-wide night lock, so no pass runs beside a night or
 * another pass.
 *
 * Its files carry the pass's name: log `<root>/runs/<nightId>-<pass>.log`, audit chain auditDir(root, '<nightId>-<pass>'),
 * state `<root>/runs/state/<nightId>-<pass>.sqlite`; `npm run verify-log -- <nightId>-<pass>` checks them.
 * Order of work:
 *   1. Checks input. Takes the night lock (<root>/runs/state/night.lock); held → prints 'error: night_already_running (...)'
 *      and returns exitCode 2, reason 'night_already_running'. The locks and the store are always released.
 *   2. spent = costFromLog(<the pass's log>), so a restart keeps counting. Squares the log with the chain after a crash
 *      (night.js's squareLogWithChain), then logs '<pass>_start' with input.startLine.
 *   3. For each item in order: with a budget, budgetStop({ spentUsd, limitUsd: budgetUsd }).stop → logs 'budget_stop' and ends
 *      with reason 'budget'. The item's thread is its newest: item.threadId, or the last of '<threadId>-retry-1',
 *      '<threadId>-retry-2', ... that exists (each is looked for only after the one before it). With retryFailed, and only
 *      then, a newest thread whose status is 'failed' gets the next retry thread, '<threadId>-retry-<k>' (k at most
 *      MAX_PASS_RETRIES, 9), which runs with input { ...item.input, retry: k }; just before it runs (after skip), '<pass>_retry'
 *      is logged: '<failed thread> failed; retrying on <new thread>'. When the 9 retries are used up, the failed status stands
 *      and '<pass>_retry' logs '<failed thread> failed; no retry left'. A failed thread is never rerun or changed, and
 *      without retryFailed nothing new is started for it. So a rerun is safe: a retry thread that a crash interrupted is the
 *      newest and resumes; one that succeeded is finished.
 *      A thread in FINISHED_STATUSES is not run again: its status is the item's result, and nothing is
 *      logged. Then skip(item), when given: a string is a reason to leave the item out: logs '<pass>_skip' with it, status
 *      'skipped'. Otherwise app.runWorkflow(workflow, item.input, { threadId, checkpointer, onEvent }), one log line per
 *      step attempt; a running thread resumes. A throw is logged as 'issue_error', status 'error'. Logs '<pass>_end' with the
 *      status.
 *   4. Logs '<pass>_stop': '<reason>: <results> of <items> <noun>'.
 * @param {object} input
 * @param {string} input.nightId  The night; '<nightId>-<pass>' must be a night id too.
 * @param {string} input.pass  2 to 8 lower-case letters: 'fix', 'dup', 'bisect'.
 * @param {string} input.root  Absolute project root.  @param {string} input.auditKey
 * @param {Array<{ threadId: string, issue: number, input: object }>} input.items
 * @param {object} input.workflow  buildFixWorkflow's result, or the like.
 * @param {string} input.startLine  @param {string} [input.noun='issues']
 * @param {number|null} input.budgetUsd  > 0, or null for a pass that calls no model.
 * @param {(item: object) => Promise<string|null>|string|null} [input.skip]  Asked just before an item would run.
 * @param {boolean} [input.retryFailed=false]  Run each item whose newest thread failed again, on a new thread (step 3).
 *   results' threadId is the thread whose status it is (the retry thread when there is one).
 * @param {(head: { index: number, hash: string }) => void} [input.onAudit]  Gets the audit chain's newest entry after every
 *   line (for the PR descriptions).
 * @param {() => number} [input.now=Date.now]  @param {(line: string) => void} [input.print=console.log]
 * @param {object} [input.deps]  Replacements: readText, takeLock, openAuditChain, appendLog, openStore, createOmega,
 *   createWorkflowCheckpointer (undefined ones are ignored).
 * @returns {Promise<{ exitCode: 0|1|2, reason: 'done'|'budget'|'night_already_running',
 *   results: Array<{ threadId: string, issue: number, status: string }>, costUsd: number }>}  exitCode 1 when a result is
 *   neither 'succeeded' nor 'skipped'. costUsd: the pass's Tirion cost, before a restart included.
 * @throws {TypeError} for bad input. Store and chain errors other than the lock pass through, after everything is closed.
 * @example await runMorningPass({ nightId: 'night-2026-12-21', pass: 'dup', root, auditKey, workflow, budgetUsd: 5, noun: 'pairs',
 *   items: [{ threadId: 'dup-1237-596', issue: 1237, input: { newer: 1237, older: 596 } }], startLine: 'pairs 1237-596' })
 *   // → { exitCode: 0, reason: 'done', results: [{ threadId: 'dup-1237-596', issue: 1237, status: 'succeeded' }], costUsd: 0.05 }
 * @example // thread fix-737 failed; retryFailed true → logs '#737  fix_retry  fix-737 failed; retrying on fix-737-retry-1', runs
 *   // fix-737-retry-1 with input { issue: 737, retry: 1 } → results [{ threadId: 'fix-737-retry-1', issue: 737, status: 'succeeded' }].
 *   // The same pass again, without retryFailed → that result again, nothing run.
 */
export async function runMorningPass(input) {
  checkInput(input);
  const {
    nightId, pass, root, auditKey, items, workflow, startLine, noun = 'issues', budgetUsd, skip = () => null, onAudit = () => {},
    now = Date.now, print = console.log, retryFailed = false,
  } = input;
  const deps = { ...REAL_DEPS, ...Object.fromEntries(Object.entries(input.deps ?? {}).filter(([, v]) => v !== undefined)) };
  const passNight = `${nightId}-${pass}`;
  const { runsDir } = projectDirs(root);
  await mkdir(path.join(root, STATE_DIR), { recursive: true });
  let lock;
  try {
    lock = await deps.takeLock({ lock: path.join(root, NIGHT_LOCK), now });
  } catch (error) {
    if (error?.code !== 'EAUDITLOCKED') throw error;
    print(`error: night_already_running (${error.message})`);
    return { exitCode: 2, reason: 'night_already_running', results: [], costUsd: 0 };
  }
  let chain;
  let store;
  let spent = 0;
  let reason = 'done';
  const results = [];
  try {
    chain = await deps.openAuditChain({ dir: auditDir(root, passNight), key: auditKey, now });
    const logText = await readTextOr(deps.readText, path.join(runsDir, `${passNight}.log`));
    spent = costFromLog(logText);
    const chained = createNightLog({ runsDir, nightId: passNight, chain, now, appendLog: deps.appendLog });
    const log = {
      ...chained,
      write: async (entry) => {
        const written = await chained.write(entry);
        if (Number.isInteger(written?.audit?.index)) onAudit({ index: written.audit.index, hash: written.audit.hash });
        return written;
      },
    };
    store = await deps.openStore(path.join(root, STATE_DIR, `${passNight}.sqlite`));
    const checkpointer = deps.createWorkflowCheckpointer({ store, durability: 'sync' });
    const app = deps.createOmega({ journal: false });
    await squareLogWithChain({ logText, chain, log, readText: deps.readText });
    await log.write({ issue: null, step: `${pass}_start`, result: startLine });
    for (const item of items) {
      const { issue } = item;
      const stop = budgetUsd === null ? { stop: false } : budgetStop({ spentUsd: spent, limitUsd: budgetUsd });
      if (stop.stop) {
        reason = 'budget';
        await log.write({ issue: null, step: 'budget_stop', result: stop.summary });
        break;
      }
      const newest = await newestThread(app, checkpointer, item.threadId);
      let { threadId, retry, state } = newest;
      const retrying = retryFailed && state?.status === 'failed';
      if (retrying && retry >= MAX_PASS_RETRIES) {
        results.push({ threadId, issue, status: state.status });
        await log.write({ issue, step: `${pass}_retry`, result: `${threadId} failed; no retry left` });
        continue;
      }
      if (retrying) {
        retry += 1;
        threadId = `${item.threadId}-retry-${retry}`;
        state = null;
      }
      if (state && FINISHED_STATUSES.includes(state.status)) {
        results.push({ threadId, issue, status: state.status });
        continue;
      }
      const why = await skip(item);
      if (typeof why === 'string') {
        results.push({ threadId, issue, status: 'skipped' });
        await log.write({ issue, step: `${pass}_skip`, result: why });
        continue;
      }
      if (retrying) await log.write({ issue, step: `${pass}_retry`, result: `${newest.threadId} failed; retrying on ${threadId}` });
      const onEvent = createStepEventHandler({ issue, log, onStepCost: (cost) => { spent += cost; } });
      const runInput = retry > 0 ? { ...item.input, retry } : item.input;
      let status;
      try {
        status = (await app.runWorkflow(workflow, runInput, { threadId, checkpointer, onEvent })).status;
      } catch (error) {
        status = 'error';
        await log.write({ issue, step: 'issue_error', result: error.message });
      }
      results.push({ threadId, issue, status });
      await log.write({ issue, step: `${pass}_end`, result: status });
    }
    await log.write({ issue: null, step: `${pass}_stop`, result: `${reason}: ${results.length} of ${items.length} ${noun}` });
  } finally {
    await closeAll(store, chain, lock);
  }
  const failed = results.some((r) => r.status !== 'succeeded' && r.status !== 'skipped');
  return { exitCode: failed ? 1 : 0, reason, results, costUsd: spent };
}
