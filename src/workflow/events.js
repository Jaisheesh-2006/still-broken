import { appendLog as realAppendLog } from '../tools/log.js';

const TIMEOUT_ERROR = /timed out after/i;
const SKIPPED_KINDS = new Set(['input', 'output']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function clip(text, max = 300) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

const REQUESTS_TAG_AT_END = /\[requests \d+\]$/;

/** Clips a step summary but keeps a trailing '[requests N]' tag whole, so the request budget can read it back. */
function clipSummary(text, max = 300) {
  const raw = String(text ?? '').trimEnd();
  const tag = REQUESTS_TAG_AT_END.exec(raw);
  if (!tag) return clip(raw, max);
  return `${clip(raw.slice(0, tag.index), max)} ${tag[0]}`.trim();
}

function attemptTag(event) {
  const parts = [`attempt ${Number.isInteger(event.attempt) ? event.attempt : 1}`];
  const pass = Array.isArray(event.loopPasses) ? event.loopPasses.at(-1) : undefined;
  if (pass && Number.isInteger(pass.pass) && Number.isInteger(pass.maxPasses)) parts.push(`pass ${pass.pass}/${pass.maxPasses}`);
  return `[${parts.join(', ')}]`;
}

/**
 * Turns one Omega workflow event into the log entry it writes, or null when it writes none. Pure.
 *
 * Lines are written for a step's end only, so each step attempt gives one line:
 *   'workflow.step.finished'  result `<content.summary, or the step status> [attempt <n>(, pass <p>/<max>)]`,
 *                             costUsd = the step output's content.costUsd when it is a finite number >= 0 (only the
 *                             Reproducer and the Sceptic report one: their Tirion turn), else 0.
 *   'workflow.step.retrying'  result `retrying: <error> [attempt <n>...]`, costUsd 0.
 *   'workflow.step.failed'    result `failed: <error> [attempt <n>...]`, costUsd 0.
 * attempt is the event's attempt (1 when absent); the pass comes from the last of event.loopPasses. The error and summary
 * are clipped to 300 characters on one line (whitespace runs become one space, '…' marks a cut). A summary that ends
 * in a '[requests <n>]' tag (steps.js's requestsTag) keeps the tag whole: only the text before it is clipped, then one
 * space and the tag follow, so budget.js's requestsFromLog still counts it however long the reason was.
 * null for: every other kind ('workflow.started', 'workflow.step.started', 'workflow.checkpointed', ...); events of the
 * input and output nodes (nodeKind 'input' or 'output'); events forwarded from a child workflow (non-empty path); an
 * event without a nodeId.
 *
 * @param {object} event  An AgentWorkflowStreamEvent.
 * @returns {{ step: string, result: string, costUsd: number, timedOut: boolean } | null}  step = the node id;
 *   timedOut = the event is 'retrying' or 'failed' and its error says 'timed out after' (Omega's step timeout).
 * @throws {TypeError} when event is not an object.
 * @example stepLogEntry({ kind: 'workflow.step.finished', nodeId: 'reproducer', nodeKind: 'tool', attempt: 1,
 *   loopPasses: [{ edgeId: 'judge-reproducer-loop', pass: 2, maxPasses: 2 }],
 *   step: { status: 'succeeded', output: { content: { summary: 'written attempt 2', costUsd: 0.21 } } } })
 *   // → { step: 'reproducer', result: 'written attempt 2 [attempt 1, pass 2/2]', costUsd: 0.21, timedOut: false }
 * @example // summary: 'veto: ' + 'x'.repeat(1000) + ' [requests 4]'
 *   // → result: 'veto: xxx…(300 characters, then …) [requests 4] [attempt 1]'
 * @example stepLogEntry({ kind: 'workflow.step.retrying', nodeId: 'sceptic', nodeKind: 'tool', attempt: 1, error: 'Workflow node sceptic timed out after 360000 ms.' })
 *   // → { step: 'sceptic', result: 'retrying: Workflow node sceptic timed out after 360000 ms. [attempt 1]', costUsd: 0, timedOut: true }
 * @example stepLogEntry({ kind: 'workflow.checkpointed', checkpoint: {} })  // → null
 */
export function stepLogEntry(event) {
  if (!isPlainObject(event)) throw new TypeError('event must be an object');
  if (Array.isArray(event.path) && event.path.length > 0) return null;
  if (typeof event.nodeId !== 'string' || event.nodeId === '' || SKIPPED_KINDS.has(event.nodeKind)) return null;
  const tag = attemptTag(event);
  if (event.kind === 'workflow.step.finished') {
    const content = isPlainObject(event.step?.output) ? event.step.output.content : undefined;
    const summary = isPlainObject(content) && typeof content.summary === 'string' && content.summary.trim() !== ''
      ? content.summary : String(event.step?.status ?? 'finished');
    const cost = isPlainObject(content) ? content.costUsd : undefined;
    const costUsd = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : 0;
    return { step: event.nodeId, result: `${clipSummary(summary)} ${tag}`, costUsd, timedOut: false };
  }
  if (event.kind === 'workflow.step.retrying' || event.kind === 'workflow.step.failed') {
    const error = String(event.error ?? event.step?.error ?? 'unknown error');
    const verb = event.kind === 'workflow.step.retrying' ? 'retrying' : 'failed';
    return { step: event.nodeId, result: `${verb}: ${clip(error)} ${tag}`, costUsd: 0, timedOut: TIMEOUT_ERROR.test(error) };
  }
  return null;
}

/**
 * The night's single writer of readable log lines: each line goes to `runs/<nightId>.log` (appendLog) and the SAME
 * line, byte for byte, to the audit chain (its fingerprint is the sha256 of that line). Writes are serialised in call
 * order, so the log and the chain always hold the same lines in the same order.
 *
 * @param {object} input
 * @param {string} input.runsDir   Folder of night logs (`<root>/runs`).
 * @param {string} input.nightId   As appendLog.
 * @param {{ append: (entry: { line: string, issue: number|null, step: string }) => Promise<object> }} input.chain
 *   An open audit chain (openAuditChain).
 * @param {() => number} [input.now=Date.now]
 * @param {typeof realAppendLog} [input.appendLog]  Default: the real one (injected in tests).
 * @returns {{ write: (entry: { issue: number|null, step: string, result: string, costUsd?: number }) =>
 *   Promise<{ file: string, line: string, audit: object }>, lines: () => number, failure: () => Error|null }}
 *   write: appends the line, then appends `{ line, issue, step }` to the chain with the line appendLog returned (so
 *   the fingerprinted text is exactly the text written, without its newline). audit is chain.append's result.
 *   lines(): how many writes have completed. failure(): the chain error that latched the log (see below), else null.
 * @throws {TypeError} when chain has no append function or appendLog is not a function. write rejects with
 *   appendLog's or the chain's errors (e.g. a bad step name).
 *   - appendLog fails: nothing was written to either file, and later writes go on as normal.
 *   - chain.append fails after appendLog wrote the line: the log is latched. That write rejects with the chain's
 *     error, and so does every later write (queued before or after), without calling appendLog or chain.append. So
 *     the log is at most one line ahead of the chain, the case a restarted night repairs (log_chain's
 *     planLogRecovery); failure() returns that error.
 * @example const log = createNightLog({ runsDir, nightId: 'night-2026-12-20', chain });
 *   await log.write({ issue: 929, step: 'judge', result: 'still_broken fails_today [attempt 1]' })
 *   // → { file: '<runsDir>/night-2026-12-20.log', line: '2026-12-20T01:02:03Z  #929  judge  still_broken fails_today [attempt 1]  $0.0000', audit: { index: 0, ... } }
 */
export function createNightLog(input) {
  const { runsDir, nightId, chain, now = Date.now, appendLog = realAppendLog } = input ?? {};
  if (typeof chain?.append !== 'function') throw new TypeError('chain must have an append function');
  if (typeof appendLog !== 'function') throw new TypeError('appendLog must be a function');
  let queue = Promise.resolve();
  let written = 0;
  let failure = null;
  const doWrite = async ({ issue, step, result, costUsd = 0 }) => {
    if (failure) throw failure;
    const { file, line } = await appendLog({ runsDir, nightId, issue, step, result, costUsd, now });
    let audit;
    try {
      audit = await chain.append({ line, issue, step });
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      throw failure;
    }
    written += 1;
    return { file, line, audit };
  };
  return {
    write(entry) {
      const run = queue.then(() => doWrite(entry ?? {}));
      queue = run.catch(() => undefined);
      return run;
    },
    lines: () => written,
    failure: () => failure,
  };
}

/**
 * Omega's onEvent handler for one issue's run: writes one log line per step attempt (stepLogEntry) through `log`,
 * reports Tirion cost, and reacts to step timeouts. Omega awaits it, so a line is written (and a leftover Tirion is
 * killed) before the next attempt or superstep starts.
 *
 * Per event, in order: 'workflow.checkpointed' (the run's own, not a child's) counts a checkpoint; stepLogEntry(event)
 * null → nothing more. Otherwise: `await log.write({ issue, step, result, costUsd })`; costUsd > 0 →
 * `await onStepCost(costUsd)`; timedOut → `await onTimeout({ issue, step, result })` (the night kills leftover Tirion
 * processes there, before Omega retries the step).
 *
 * @param {object} input
 * @param {number} input.issue  Positive integer.
 * @param {{ write: Function }} input.log  From createNightLog.
 * @param {(costUsd: number) => (void|Promise<void>)} [input.onStepCost]
 * @param {(info: { issue: number, step: string, result: string }) => (void|Promise<void>)} [input.onTimeout]
 * @returns {((event: object) => Promise<void>) & { stats: () => { lines: number, checkpoints: number, timeouts: number,
 *   costUsd: number } }}  stats: lines written, checkpoints seen, timed-out step attempts, Tirion cost summed, for this
 *   handler only.
 * @throws {TypeError} when issue is not a positive integer, log has no write function, or a callback is given and is
 *   not a function. The handler rejects with log.write's or a callback's error; Omega then fails the run (a throw on a
 *   step event fails it, by Omega's rules), so a broken log never goes unnoticed.
 * @example const onEvent = createStepEventHandler({ issue: 929, log, onStepCost: (c) => { spent += c; } });
 *   await app.runWorkflow(workflow, { issue: 929 }, { threadId: 'issue-929', checkpointer, onEvent });
 *   onEvent.stats()  // → { lines: 7, checkpoints: 9, timeouts: 0, costUsd: 0.26 }
 */
export function createStepEventHandler(input) {
  const { issue, log, onStepCost, onTimeout } = input ?? {};
  if (!Number.isInteger(issue) || issue <= 0) throw new TypeError('issue must be a positive integer');
  if (typeof log?.write !== 'function') throw new TypeError('log must have a write function');
  for (const [name, fn] of [['onStepCost', onStepCost], ['onTimeout', onTimeout]]) {
    if (fn !== undefined && typeof fn !== 'function') throw new TypeError(`${name} must be a function`);
  }
  const stats = { lines: 0, checkpoints: 0, timeouts: 0, costUsd: 0 };
  const handler = async (event) => {
    if (!isPlainObject(event)) return;
    if (event.kind === 'workflow.checkpointed' && !(Array.isArray(event.path) && event.path.length > 0)) {
      stats.checkpoints += 1;
    }
    const entry = stepLogEntry(event);
    if (entry === null) return;
    await log.write({ issue, step: entry.step, result: entry.result, costUsd: entry.costUsd });
    stats.lines += 1;
    if (entry.costUsd > 0) {
      stats.costUsd += entry.costUsd;
      if (onStepCost) await onStepCost(entry.costUsd);
    }
    if (entry.timedOut) {
      stats.timeouts += 1;
      if (onTimeout) await onTimeout({ issue, step: entry.step, result: entry.result });
    }
  };
  handler.stats = () => ({ ...stats });
  return handler;
}
