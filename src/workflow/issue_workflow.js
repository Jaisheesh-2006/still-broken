import {
  defineWorkflow, inputStep, outputStep, toolStep, workflowEdge, workflowLoopCeiling, workflowLoopEdge,
  workflowToMermaid,
} from '@future-agi/omega-core';
import {
  MAX_ATTEMPTS, SCEPTIC_TRIES, STEP_IDS, checkTestStep, clerkStep, createStepDeps, examinerStep, judgeStep, openPrStep, publishStep,
  reproducerStep, scepticStep, scoutStep, sonarGateStep,
} from './steps.js';

/** The workflow id Omega records every issue thread under. */
export const ISSUE_WORKFLOW_ID = 'nightshift-issue';

/** The thread id of one issue: `issue-<n>` (one Omega thread per issue). */
export function threadIdFor(issue) {
  if (!Number.isInteger(issue) || issue <= 0) throw new TypeError(`issue must be a positive integer, got ${issue}`);
  return `issue-${issue}`;
}

const ISSUE = '{{input.issue}}';
const SCOUT = '{{nodes.scout.content}}';
const REP = '{{nodes.reproducer.content}}';
const CHECK = '{{nodes.check_test.content}}';
const PR = '{{nodes.open_pr.content}}';
const GATE = '{{nodes.sonar_gate.content}}';
const PUBLISH = '{{nodes.publish.content}}';
const EXAM = '{{nodes.examiner.content}}';
const SCEPTIC = '{{nodes.sceptic.content}}';
const JUDGE = '{{nodes.judge.content}}';

/**
 * One row per role: what the step does, the earlier outputs it reads (Omega templates; a whole-string template keeps
 * the value's type, and one that names a step that has not run gives null), its retry for thrown errors, and its
 * Omega tool annotations. Every step is idempotent (AGENTS.md rerun rules); `destructive` and `risk` mark the steps
 * that reset a worktree, overwrite a ledger record, or write to the fork (open_pr force-moves its own branch; publish
 * merges or closes a PR). No step is 'high' risk: that would make Omega ask for approval.
 * publish has retry { maxAttempts: 2, backoffMs: 10000 }, so a failed GitHub reply (#1424) doesn't fail the issue; the
 * sceptic also reads check_test's output (its notFound values).
 */
export const STEP_SPECS = Object.freeze({
  scout: {
    label: 'Scout', description: 'Reads the issue (cached), the npm versions and the version the issue reports.',
    run: scoutStep, args: { issue: ISSUE }, retry: { maxAttempts: 3, backoffMs: 2000 },
    annotations: { idempotent: true, openWorld: true, risk: 'low' },
  },
  reproducer: {
    label: 'Reproducer', description: 'Tirion writes one test that reproduces the report (retry: with the reason).',
    run: reproducerStep, args: { issue: ISSUE, scout: SCOUT, judge: JUDGE }, retry: { maxAttempts: 2, backoffMs: 5000 },
    annotations: { idempotent: true, destructive: true, risk: 'medium' },
  },
  check_test: {
    label: 'check_test', description: "Screens the proof's source, runs it on today's version, checks its expected values.",
    run: checkTestStep, args: { issue: ISSUE, scout: SCOUT, rep: REP }, retry: { maxAttempts: 2, backoffMs: 2000 },
    annotations: { idempotent: true, risk: 'low' },
  },
  open_pr: {
    label: 'open_pr', description: 'Publishes the proof as a regression test PR in the fork (one branch per issue).',
    run: openPrStep, args: { issue: ISSUE, scout: SCOUT, rep: REP, check: CHECK }, retry: { maxAttempts: 2, backoffMs: 10000 },
    annotations: { idempotent: true, destructive: true, openWorld: true, risk: 'medium' },
  },
  sonar_gate: {
    label: 'sonar_gate', description: "Reads SonarQube's gate and new issues for the PR's exact head commit.",
    run: sonarGateStep, args: { issue: ISSUE, pr: PR }, retry: { maxAttempts: 1 },
    annotations: { idempotent: true, readOnly: true, openWorld: true, risk: 'low' },
  },
  examiner: {
    label: 'Examiner', description: 'Runs the proof on the reported version, finds the fix version, checks duplicates.',
    run: examinerStep, args: { issue: ISSUE, scout: SCOUT, rep: REP, check: CHECK }, retry: { maxAttempts: 2, backoffMs: 2000 },
    annotations: { idempotent: true, risk: 'low' },
  },
  sceptic: {
    label: 'Sceptic', description: 'Tirion on another model, read-only, sees only the issue and the proof; may veto.',
    run: scepticStep, args: { issue: ISSUE, scout: SCOUT, rep: REP, exam: EXAM, check: CHECK }, retry: { maxAttempts: 2, backoffMs: 5000 },
    annotations: { idempotent: true, risk: 'low' },
  },
  judge: {
    label: 'Judge', description: 'Applies the verdict rules; sends a weak test or a veto back to the Reproducer once.',
    run: judgeStep, args: { issue: ISSUE, rep: REP, check: CHECK, pr: PR, gate: GATE, exam: EXAM, sceptic: SCEPTIC, prev: JUDGE },
    retry: { maxAttempts: 1 }, annotations: { idempotent: true, readOnly: true, risk: 'low' },
  },
  publish: {
    label: 'publish', description: 'Merges a passing regression test, leaves a still-broken test open, closes the rest.',
    run: publishStep, args: { issue: ISSUE, judge: JUDGE, pr: PR, gate: GATE }, retry: { maxAttempts: 2, backoffMs: 10000 },
    annotations: { idempotent: true, destructive: true, openWorld: true, risk: 'medium' },
  },
  clerk: {
    label: 'Clerk', description: 'Saves the proof and writes the ledger record keyed by issue.',
    run: clerkStep, args: { issue: ISSUE, scout: SCOUT, judge: JUDGE, publish: PUBLISH }, retry: { maxAttempts: 3, backoffMs: 1000 },
    annotations: { idempotent: true, destructive: true, risk: 'low' },
  },
});

/**
 * Each step's `config.timeout` (ms), which bounds one attempt of a hung step and aborts its signal. Pure.
 * @param {{ reproducerTimeoutSec?: number, scepticTimeoutSec?: number, gateTimeoutMs?: number, mergeTimeoutMs?: number }}
 *   [config]  Defaults 900, 300, 480000 and 600000.
 * @returns {{ scout: number, reproducer: number, check_test: number, open_pr: number, sonar_gate: number,
 *   examiner: number, sceptic: number, judge: number, publish: number, clerk: number }}  scout 120000; reproducer
 *   reproducerTimeoutSec*1000 + 90000 (run_tirion's 30 s grace plus worktree work); check_test 600000; open_pr 600000
 *   (it installs and runs the reported version per zone to pick the verdict zone, and lints with the fork's ESLint);
 *   sonar_gate gateTimeoutMs + 60000; examiner 900000; sceptic 2*scepticTimeoutSec*1000 + 60000 (SCEPTIC_TRIES calls);
 *   judge 30000; publish mergeTimeoutMs + 120000; clerk 60000.
 * @throws {TypeError} when a given timeout is not a positive integer.
 * @example stepTimeouts({ reproducerTimeoutSec: 900, scepticTimeoutSec: 300 }).reproducer  // → 990000
 * @example stepTimeouts().judge  // → 30000
 */
export function stepTimeouts(config = {}) {
  const { reproducerTimeoutSec = 900, scepticTimeoutSec = 300, gateTimeoutMs = 480_000, mergeTimeoutMs = 600_000 } = config ?? {};
  for (const [name, value] of [['reproducerTimeoutSec', reproducerTimeoutSec], ['scepticTimeoutSec', scepticTimeoutSec],
    ['gateTimeoutMs', gateTimeoutMs], ['mergeTimeoutMs', mergeTimeoutMs]]) {
    if (!Number.isInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`);
  }
  return {
    scout: 120_000, reproducer: reproducerTimeoutSec * 1000 + 90_000, check_test: 600_000, open_pr: 600_000,
    sonar_gate: gateTimeoutMs + 60_000, examiner: 900_000, judge: 30_000,
    sceptic: SCEPTIC_TRIES * scepticTimeoutSec * 1000 + 60_000,
    publish: mergeTimeoutMs + 120_000, clerk: 60_000,
  };
}

/**
 * The longest one step can run, all its attempts and backoffs included: how early the night must start draining so
 * the step in flight ends before the deadline. Pure.
 * @param {{ reproducerTimeoutSec?: number, scepticTimeoutSec?: number }} [config]
 * @returns {number} max over STEP_SPECS of timeout * maxAttempts + backoffMs * (maxAttempts - 1), in ms.
 * @example drainHeadroomMs({ reproducerTimeoutSec: 900, scepticTimeoutSec: 300 })  // → 1985000 (the Reproducer: 2 × 990 s + 5 s)
 */
export function drainHeadroomMs(config = {}) {
  const timeouts = stepTimeouts(config);
  return Math.max(...STEP_IDS.map((id) => {
    const { maxAttempts = 1, backoffMs = 0 } = STEP_SPECS[id].retry;
    return timeouts[id] * maxAttempts + backoffMs * (maxAttempts - 1);
  }));
}

function defineIssueWorkflow(executeFor, timeouts) {
  const steps = STEP_IDS.map((id) => {
    const spec = STEP_SPECS[id];
    const tool = {
      name: `nightshift_${id}`,
      description: spec.description,
      inputSchema: { type: 'object', additionalProperties: true },
      annotations: { ...spec.annotations },
      execute: executeFor(id),
    };
    return toolStep(id, tool, {
      label: spec.label, description: spec.description, arguments: spec.args, retry: { ...spec.retry },
      config: { timeout: timeouts[id] },
    });
  });
  const is = (path, equals) => ({ condition: { path, equals } });
  return defineWorkflow({
    id: ISSUE_WORKFLOW_ID,
    name: 'NightShift issue',
    description: 'Rechecks one dayjs bug report: Scout, Reproducer, check_test, open_pr, sonar_gate, Examiner, Sceptic, Judge, publish, Clerk.',
    steps: [inputStep(), ...steps, outputStep('final', { inputFrom: 'nodes.clerk.content' })],
    edges: [
      workflowEdge('input', 'scout'),
      workflowEdge('scout', 'reproducer', { ...is('output.content.outcome', 'ready'), label: 'ready' }),
      workflowEdge('scout', 'clerk', { kind: 'fallback', label: 'not checked' }),
      workflowEdge('reproducer', 'check_test', { ...is('output.content.outcome', 'written'), label: 'proof written' }),
      workflowEdge('reproducer', 'judge', { kind: 'fallback', label: 'no proof' }),
      workflowEdge('check_test', 'open_pr', { ...is('output.content.ok', true), label: 'strong test' }),
      workflowEdge('check_test', 'judge', { kind: 'fallback', label: 'weak test' }),
      workflowEdge('open_pr', 'sonar_gate', { ...is('output.content.ready', true), label: 'PR ready' }),
      workflowEdge('open_pr', 'judge', { kind: 'fallback', label: 'no PR' }),
      workflowEdge('sonar_gate', 'examiner', { ...is('output.content.ok', true), label: 'gate passed' }),
      workflowEdge('sonar_gate', 'judge', { kind: 'fallback', label: 'SonarQube rejected' }),
      workflowEdge('examiner', 'sceptic'),
      workflowEdge('sceptic', 'judge'),
      workflowLoopEdge('judge', 'reproducer', {
        until: { path: 'output.content.retry', equals: false }, maxPasses: MAX_ATTEMPTS, label: 'retry once',
      }),
      workflowEdge('judge', 'publish', { ...is('output.content.retry', false), label: 'final' }),
      workflowEdge('publish', 'clerk'),
      workflowEdge('clerk', 'final'),
    ],
  });
}

/**
 * Builds the Omega workflow for one issue (run it with input `{ issue }` on thread threadIdFor(issue)).
 *
 * Graph (one toolStep per role, each with a label and description; tool names 'nightshift_<step>'):
 *   input → scout → reproducer → check_test → open_pr → sonar_gate → examiner → sceptic → judge → publish → clerk → final
 *   scout → clerk               when scout's outcome is not 'ready' (fallback edge): recorded as not checked
 *   reproducer → judge          when no proof was written (fallback): a Tirion timeout/failure is unsettled
 *   check_test → judge          when the test is weak (fallback): the Sceptic is skipped
 *   open_pr → judge             when output.content.ready is not true (fallback): no PR, so no gate
 *   sonar_gate → judge          when output.content.ok is not true (fallback): SonarQube rejected the test; the retry
 *                               carries its findings
 *   judge → reproducer          the ONE loop edge: until output.content.retry equals false, maxPasses MAX_ATTEMPTS (2)
 *   judge → publish → clerk     when output.content.retry is false
 * Conditions read `output.content.<field>`: a tool step's output is Omega's tool result { id, name, ok, content, metadata }.
 * Each step reads the workflow input and earlier outputs by template (STEP_SPECS[id].args), has its STEP_SPECS retry
 * and stepTimeouts(config) timeout, and calls the step function from steps.js with the deps below and Omega's tool
 * context (whose signal a step timeout aborts).
 *
 * @param {object} deps  As createStepDeps: { config, tools?, now?, run? }.
 * @returns {{ workflow: object, agents: object[], tools: object[] }} defineWorkflow's result (pass it to
 *   app.runWorkflow). workflow.id is ISSUE_WORKFLOW_ID.
 * @throws {TypeError} as createStepDeps (e.g. equal models, a relative tirionExe).
 * @example const built = buildIssueWorkflow({ config: { root, tirionExe, nightId: 'night-2026-12-21', reproducerModel: 'claude-opus-5-5', scepticModel: 'claude-sonnet-5-5', costCapUsd: 1 } });
 *   await app.runWorkflow(built, { issue: 929 }, { threadId: threadIdFor(929), checkpointer, onEvent, drain })
 * @example buildIssueWorkflow({ config: { ...config, scepticModel: config.reproducerModel } })  // throws TypeError('reproducerModel and scepticModel must differ')
 */
export function buildIssueWorkflow(deps) {
  const stepDeps = createStepDeps(deps);
  return defineIssueWorkflow((id) => (args, ctx) => STEP_SPECS[id].run(args, stepDeps, ctx), stepTimeouts(stepDeps.config));
}

function diagramOnly() {
  return defineIssueWorkflow(() => async () => {
    throw new Error('diagram-only workflow: build it with buildIssueWorkflow to run it');
  }, stepTimeouts());
}

/**
 * The role diagram as Mermaid text, for the README and the video. Pure; nothing runs.
 * @returns {string} Omega's workflowToMermaid of the issue workflow: starts with 'flowchart', one node per step
 *   (labels Scout, Reproducer, check_test, open_pr, sonar_gate, Examiner, Sceptic, Judge, publish, Clerk) and one arrow
 *   per edge, the loop included.
 * @example issueWorkflowMermaid().startsWith('flowchart')  // → true
 */
export function issueWorkflowMermaid() {
  return workflowToMermaid(diagramOnly().workflow);
}

/**
 * The most runs one issue's thread can make, from the loop declaration (Omega's workflowLoopCeiling). Pure.
 * @returns {{ nodeRuns: Record<string, number>, maxStepRuns: number }}  Every role in the loop body (reproducer,
 *   check_test, open_pr, sonar_gate, examiner, sceptic, judge) at most 2, the others (input, scout, publish, clerk,
 *   final) 1; maxStepRuns 19, far below the default maxSupersteps of 64.
 * @example issueWorkflowCeiling().nodeRuns.reproducer  // → 2
 */
export function issueWorkflowCeiling() {
  const { nodeRuns, maxStepRuns } = workflowLoopCeiling(diagramOnly().workflow);
  return { nodeRuns: { ...nodeRuns }, maxStepRuns };
}
