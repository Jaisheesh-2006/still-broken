import path from 'node:path';
import { MAX_NIGHT_ID_LENGTH, isNightId } from './log.js';
import {
  CommandSubagentRunner,
  LocalSandbox,
  createDelegatedWorkerAdapterSubagentProfile,
  createOmegaDelegatedWorkerAdapterManifest,
  formatSchemaErrors,
  validateAgainstSchema,
} from '@future-agi/omega-core';

/**
 * The Tirion roles run_tirion knows, and how each is named in Omega's records: the Reproducer and the Fixer as
 * 'implementer', the Sceptic and the Reporter (both read-only) as 'reviewer'.
 */
export const ROLES = Object.freeze({
  reproducer: Object.freeze({ workerRole: 'implementer', capabilities: Object.freeze(['code_edit', 'test_execution']) }),
  sceptic: Object.freeze({ workerRole: 'reviewer', capabilities: Object.freeze(['code_review']) }),
  fixer: Object.freeze({ workerRole: 'implementer', capabilities: Object.freeze(['code_edit']) }),
  reporter: Object.freeze({ workerRole: 'reviewer', capabilities: Object.freeze(['code_review']) }),
});

/** Omega's generic MCP tools (not tied to one server), denied to every role. */
const GENERIC_MCP_TOOLS = Object.freeze(['mcp_complete', 'mcp_get_prompt', 'mcp_list_prompts', 'mcp_list_resources', 'mcp_read_resource']);

/**
 * Tools each role is denied by default (`--deny-tool`, `*` wildcards). The Sceptic is read-only: no edits, no shell.
 * The Reproducer only writes one file: it is denied the shell and every search and read tool (shell, glob, grep,
 * list_dir, tree_view, read_slice), because dayjs is not in its worktree and a look outside the workspace is an ask that
 * fail-on-ask turns into the end of the turn (trial-2026-12-20: #933, #1137 and #1237 lost attempt 1 on
 * `glob` of 'C:/Program Files/nodejs'); a denied tool is refused without ending the turn.
 * Neither role may browse the web, delegate or use any MCP tool ('mcp*': Tirion names them `mcp__<server>__<tool>` and
 * `mcp_*`). `--mcp-config` only adds servers, so the user-level ones (sonarqube, omega-docs) are removed this way.
 * The Reporter is read-only like the Sceptic. The Fixer edits files in its worktree (its edits pass the hook_guard
 * PreToolUse hook) but runs no shell; of the MCP tools it keeps only SonarQube's read tools: omega-docs, Omega's
 * generic MCP tools and SonarQube's `change_*` tools (accepting issues, marking hotspots) are denied.
 * @example DEFAULT_DENY_TOOLS.reproducer
 *   // → ['shell', 'glob', 'grep', 'list_dir', 'tree_view', 'read_slice', 'webfetch', 'websearch', 'delegate*', 'mcp*']
 * @example DEFAULT_DENY_TOOLS.sceptic
 *   // → ['apply_patch', 'write_file', 'shell', 'webfetch', 'websearch', 'delegate*', 'mcp*']
 * @example DEFAULT_DENY_TOOLS.fixer
 *   // → ['shell', 'webfetch', 'websearch', 'delegate*', 'mcp__omega_docs__*', 'mcp__sonarqube__change_*',
 *   //    'mcp_complete', 'mcp_get_prompt', 'mcp_list_prompts', 'mcp_list_resources', 'mcp_read_resource']
 */
export const DEFAULT_DENY_TOOLS = Object.freeze({
  reproducer: Object.freeze([
    'shell', 'glob', 'grep', 'list_dir', 'tree_view', 'read_slice', 'webfetch', 'websearch', 'delegate*', 'mcp*',
  ]),
  sceptic: Object.freeze(['apply_patch', 'write_file', 'shell', 'webfetch', 'websearch', 'delegate*', 'mcp*']),
  fixer: Object.freeze([
    'shell', 'webfetch', 'websearch', 'delegate*', 'mcp__omega_docs__*', 'mcp__sonarqube__change_*', ...GENERIC_MCP_TOOLS,
  ]),
  reporter: Object.freeze(['apply_patch', 'write_file', 'shell', 'webfetch', 'websearch', 'delegate*', 'mcp*']),
});

/** The longest night id a session id may carry (log.js's MAX_NIGHT_ID_LENGTH, re-exported). */
export { MAX_NIGHT_ID_LENGTH };
const MAX_SESSION_ID_LENGTH = 128;

/**
 * The Tirion session id of one issue, role and night: `issue-<issue>-<role>-<nightId>`. Pure. A rerun in the same night
 * returns to the same conversation; another night starts a new one. The Reporter words a whole night, so its id is
 * `report-<nightId>` and issue is ignored for it.
 * @param {object} input
 * @param {number} input.issue    Positive integer (any value for the Reporter).
 * @param {'reproducer'|'sceptic'|'fixer'|'reporter'} input.role
 * @param {string} input.nightId  1 to MAX_NIGHT_ID_LENGTH (64) characters of ASCII letters, digits, '.', '_' and '-',
 *   starting with a letter or digit (Tirion's session-id characters).
 * @returns {string}
 * @throws {TypeError} for an unknown role, an issue that is not a positive integer, an invalid nightId ('invalid
 *   nightId: <value>'), or a result longer than 128 characters.
 * @example sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'night-2026-12-21' })  // → 'issue-929-sceptic-night-2026-12-21'
 * @example sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'a/b' })  // throws TypeError('invalid nightId: a/b')
 */
export function sessionIdFor(input) {
  const { issue, role, nightId } = input ?? {};
  checkRole(role);
  if (role !== 'reporter') checkPositiveInteger(issue, 'issue');
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  const id = role === 'reporter' ? `report-${nightId}` : `issue-${issue}-${role}-${nightId}`;
  if (id.length > MAX_SESSION_ID_LENGTH) throw new TypeError(`session id longer than ${MAX_SESSION_ID_LENGTH} characters`);
  return id;
}

/** No MCP servers: headless Tirion would otherwise load every user-level server. */
export const EMPTY_MCP_CONFIG = '{}';

/** Fixed manifest date, so a role's manifest (and its fingerprint) is the same on every run. */
const MANIFEST_CREATED_AT = '2026-12-19T00:00:00.000Z';
/** Extra time Omega's runner waits past Tirion's own --timeout, so Tirion can write its terminal record first. */
const RUNNER_GRACE_MS = 30_000;
const PROFILE_ENV = ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA'];

function checkRole(role) {
  if (!Object.hasOwn(ROLES, role)) {
    throw new TypeError(`role must be one of ${Object.keys(ROLES).join(', ')}`);
  }
}

function checkPositiveInteger(value, name) {
  if (!Number.isInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`);
}

function checkAbsolute(value, name) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new TypeError(`${name} must be an absolute path`);
}

function checkText(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
}

/**
 * Builds the argument array for one headless Tirion run. Pure. The prompt is NOT in it: it goes on stdin
 * (`--prompt -`).
 *
 * @param {object} input
 * @param {'reproducer'|'sceptic'|'fixer'|'reporter'} input.role
 * @param {number} input.issue        Issue number, a positive integer.
 * @param {string} input.nightId      The night this run belongs to (see sessionIdFor).
 * @param {string} input.cwd          Absolute path of the working directory (the worktree).
 * @param {number} input.timeoutSec   Positive integer: Tirion's own wall-clock limit (`--timeout`).
 * @param {number} input.maxRequests  Positive integer: `--max-model-requests` per turn.
 * @param {string} input.model        Base model, e.g. 'claude-sonnet-5-5' (`--build-base-model`; headless Tirion has
 *   no --model flag).
 * @param {string} [input.providerProfile]  Saved provider profile, e.g. 'claude-plan' (`--build-provider-profile`).
 *   Omitted: Tirion's configured route.
 * @param {string} [input.outputSchemaFile]  Absolute path of a JSON Schema file (`--output-schema @<file>`). Omitted:
 *   no flag. Note: the claude-plan route refuses --output-schema before the turn (exit 1).
 * @param {string} [input.mcpConfig=EMPTY_MCP_CONFIG]  Inline JSON map of MCP servers (`--mcp-config`).
 * @param {string[]} [input.denyTools=DEFAULT_DENY_TOOLS[role]]  Patterns, one `--deny-tool` each, in order.
 * @param {string} [input.hooksConfig]  A hooks.json document as inline JSON (`--hooks-config`; hook_guard's
 *   hooksConfigFor). Omitted: no flag.
 * @returns {string[]} Exactly, in this order:
 *   ['--prompt', '-', '--cd', cwd, '--access', 'workspace', '--prompt-permission-mode', 'fail-on-ask',
 *    '--timeout', String(timeoutSec), '--format', 'result-json', '--session-id', `issue-${issue}-${role}-${nightId}`,
 *    '--resume-existing', '--max-model-requests', String(maxRequests), '--no-memory-auto-save', '--no-subagents',
 *    ...(providerProfile ? ['--build-provider-profile', providerProfile] : []), '--build-base-model', model,
 *    '--mcp-config', mcpConfig, ...(hooksConfig ? ['--hooks-config', hooksConfig] : []),
 *    ...(outputSchemaFile ? ['--output-schema', `@${outputSchemaFile}`] : []),
 *    ...denyTools.flatMap((p) => ['--deny-tool', p])]
 *   `--resume-existing` is safe on the first run: when the id names no session yet, Tirion starts one under it
 *   (checked live 19 Dec), so a rerun of the step in the same night returns to the same conversation. The default
 *   denyTools of both roles end with 'mcp*', so the args end with '--deny-tool', 'mcp*'. The Reproducer's default
 *   denyTools start with 'shell', 'glob', 'grep', 'list_dir', 'tree_view', 'read_slice'; '--prompt-permission-mode',
 *   'fail-on-ask' stays for both roles.
 * @throws {TypeError} when role is not one of ROLES ('role must be one of reproducer, sceptic, fixer, reporter');
 *   issue (except for the Reporter), timeoutSec or maxRequests is not a positive integer; nightId is invalid (as
 *   sessionIdFor: 'invalid nightId: <value>'); cwd or outputSchemaFile is not an absolute path; model,
 *   providerProfile, mcpConfig or hooksConfig is not a non-empty string; denyTools is not an array of non-empty strings.
 *
 * @example buildTirionArgs({ role: 'sceptic', issue: 929, nightId: 'night-2026-12-21', cwd: 'C:\\wt\\929', timeoutSec: 300, maxRequests: 8, model: 'claude-sonnet-5-5', providerProfile: 'claude-plan' })
 *   // → ['--prompt', '-', '--cd', 'C:\\wt\\929', ..., '--session-id', 'issue-929-sceptic-night-2026-12-21',
 *   //    '--resume-existing', ..., '--build-provider-profile', 'claude-plan', '--build-base-model', 'claude-sonnet-5-5',
 *   //    '--mcp-config', '{}', '--deny-tool', 'apply_patch', '--deny-tool', 'write_file', ..., '--deny-tool', 'mcp*']
 * @example buildTirionArgs({ role: 'judge', issue: 929, nightId: 'n1', cwd: 'C:\\wt', timeoutSec: 1, maxRequests: 1, model: 'm' })
 *   // throws TypeError('role must be one of reproducer, sceptic, fixer, reporter')
 * @example buildTirionArgs({ role: 'reproducer', issue: 929, nightId: 'n1', cwd: 'wt', timeoutSec: 1, maxRequests: 1, model: 'm' })
 *   // throws TypeError('cwd must be an absolute path')
 */
export function buildTirionArgs(input) {
  const {
    role, issue, nightId, cwd, timeoutSec, maxRequests, model, providerProfile, outputSchemaFile,
    mcpConfig = EMPTY_MCP_CONFIG, denyTools, hooksConfig,
  } = input ?? {};
  const sessionId = sessionIdFor({ issue, role, nightId });
  checkAbsolute(cwd, 'cwd');
  checkPositiveInteger(timeoutSec, 'timeoutSec');
  checkPositiveInteger(maxRequests, 'maxRequests');
  checkText(model, 'model');
  if (providerProfile !== undefined) checkText(providerProfile, 'providerProfile');
  if (outputSchemaFile !== undefined) checkAbsolute(outputSchemaFile, 'outputSchemaFile');
  checkText(mcpConfig, 'mcpConfig');
  if (hooksConfig !== undefined) checkText(hooksConfig, 'hooksConfig');
  const deny = denyTools ?? DEFAULT_DENY_TOOLS[role];
  if (!Array.isArray(deny) || deny.some((p) => typeof p !== 'string' || p.trim() === '')) {
    throw new TypeError('denyTools must be an array of non-empty strings');
  }
  return [
    '--prompt', '-',
    '--cd', cwd,
    '--access', 'workspace',
    '--prompt-permission-mode', 'fail-on-ask',
    '--timeout', String(timeoutSec),
    '--format', 'result-json',
    '--session-id', sessionId,
    '--resume-existing',
    '--max-model-requests', String(maxRequests),
    '--no-memory-auto-save',
    '--no-subagents',
    ...(providerProfile === undefined ? [] : ['--build-provider-profile', providerProfile]),
    '--build-base-model', model,
    '--mcp-config', mcpConfig,
    ...(hooksConfig === undefined ? [] : ['--hooks-config', hooksConfig]),
    ...(outputSchemaFile === undefined ? [] : ['--output-schema', `@${outputSchemaFile}`]),
    ...deny.flatMap((pattern) => ['--deny-tool', pattern]),
  ];
}

/**
 * The Omega worker manifest for one role, so the role is named in Omega's records: the Reproducer as 'implementer',
 * the Sceptic as 'reviewer'. Deterministic: the same role and exe give the same manifest and fingerprint.
 *
 * @param {object} input
 * @param {'reproducer'|'sceptic'|'fixer'|'reporter'} input.role
 * @param {string} input.tirionExe  Absolute path of tirion.exe.
 * @returns {object} An OmegaDelegatedWorkerAdapterManifest (plain JSON): adapterId 'nightshift-<role>',
 *   name 'NightShift <role>', command tirionExe, args [], taskDelivery 'stdin', roles [workerRole],
 *   capabilityRefs ROLES[role].capabilities, secretRefs ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA'],
 *   envVarRefs ['TIRION_SESSION_COST_CAP_USD'], supportsResume true, supportsReview (role === 'sceptic'),
 *   createdAt '2026-12-19T00:00:00.000Z', plus Omega's protocol and fingerprint fields.
 * @throws {TypeError} when role is unknown or tirionExe is not an absolute path.
 *
 * @example createRoleManifest({ role: 'sceptic', tirionExe: 'C:\\tirion\\tirion.exe' }).roles   // → ['reviewer']
 * @example createRoleManifest({ role: 'reproducer', tirionExe: 'C:\\tirion\\tirion.exe' }).adapterId   // → 'nightshift-reproducer'
 */
export function createRoleManifest(input) {
  const { role, tirionExe } = input ?? {};
  checkRole(role);
  checkAbsolute(tirionExe, 'tirionExe');
  const { workerRole, capabilities } = ROLES[role];
  return createOmegaDelegatedWorkerAdapterManifest({
    adapterId: `nightshift-${role}`,
    name: `NightShift ${role}`,
    createdAt: MANIFEST_CREATED_AT,
    runtimeKind: workerRole === 'reviewer' ? 'review_worker' : 'code_worker',
    command: tirionExe,
    args: [],
    taskDelivery: 'stdin',
    subagentRuntime: workerRole === 'reviewer' ? 'review-agent' : 'code-agent',
    roles: [workerRole],
    capabilityRefs: [...capabilities],
    secretRefs: [...PROFILE_ENV],
    envVarRefs: ['TIRION_SESSION_COST_CAP_USD'],
    supportsResume: true,
    supportsReview: role === 'sceptic',
  });
}

/** The pinned PATH: tirion.exe's folder, PowerShell 7, System32 and SystemRoot, plus extraPath; absolute only. */
function pinnedPath(tirionExe, env, extraPath) {
  const systemRoot = env.SystemRoot ?? 'C:\\Windows';
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files';
  const entries = [
    path.dirname(tirionExe),
    path.join(programFiles, 'PowerShell', '7'),
    path.join(systemRoot, 'System32'),
    systemRoot,
    ...extraPath,
  ];
  return [...new Set(entries.filter((entry) => path.isAbsolute(entry)))].join(path.delimiter);
}

/** Parses Tirion's result-json (one JSON object on stdout); null when it isn't one. */
function parseResultJson(stdout) {
  try {
    const value = JSON.parse(String(stdout ?? '').trim());
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The body of the first ``` fence whose opening line is ``` or ```json (any case), up to the next ```; undefined when
 * there is none. Plain indexOf scanning, so the time stays linear in the text's length (no regex backtracking on
 * model output).
 */
function fencedBody(text) {
  for (let open = text.indexOf('```'); open !== -1; open = text.indexOf('```', open + 3)) {
    let i = open + 3;
    if (text.slice(i, i + 4).toLowerCase() === 'json') i += 4;
    while (text[i] === ' ' || text[i] === '\t' || text[i] === '\r') i += 1;
    if (text[i] !== '\n') continue;
    const close = text.indexOf('```', i + 1);
    return close === -1 ? undefined : text.slice(i + 1, close);
  }
  return undefined;
}

/** Reads a JSON answer from final_text: the whole text, or a ```json fence, or the outermost {...}. */
function parseAnswer(text) {
  if (typeof text !== 'string') return undefined;
  const candidates = [text.trim(), fencedBody(text)?.trim()];
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) candidates.push(text.slice(start, end + 1));
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next form
    }
  }
  return undefined;
}

function firstLine(text, max = 300) {
  const line = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l !== '') ?? '';
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** Turns the runner's result into run_tirion's plain JSON result. */
function interpret(run, schema) {
  const json = parseResultJson(run.stdout);
  const turnMicros = json?.usage?.turn?.estimated_usd_micros;
  const base = {
    output: null,
    costUsd: Number.isFinite(turnMicros) ? turnMicros / 1e6 : null,
    modelRequests: Number.isInteger(json?.model_steps) ? json.model_steps : null,
    exitCode: Number.isInteger(run.exitCode) ? run.exitCode : null,
  };
  const tirionError = typeof json?.error === 'string' && json.error !== '' ? firstLine(json.error, 500) : null;
  if (run.exitCode === 143) return { outcome: 'timeout', ...base, reason: 'exit_143' };
  if (run.timedOut === true || run.status === 'timed_out') return { outcome: 'timeout', ...base, reason: 'runner_timeout' };
  if (run.cancelled === true || run.status === 'cancelled') return { outcome: 'failed', ...base, reason: 'cancelled' };
  if (run.exitCode !== 0) {
    return { outcome: 'failed', ...base, reason: tirionError ?? (firstLine(run.stderr) || `exit_${run.exitCode}`) };
  }
  if (json === null) return { outcome: 'failed', ...base, reason: 'result_json_unparseable' };
  if (json.outcome?.status !== 'completed') {
    return { outcome: 'failed', ...base, reason: tirionError ?? `status_${json.outcome?.status ?? 'missing'}` };
  }
  if (schema === undefined) {
    return { outcome: 'ok', ...base, output: typeof json.final_text === 'string' ? json.final_text : '', reason: null };
  }
  const answer = json.structured_output !== undefined ? json.structured_output : parseAnswer(json.final_text);
  if (answer === undefined) return { outcome: 'schema_invalid', ...base, reason: 'answer_not_json' };
  const check = validateAgainstSchema(answer, schema);
  if (!check.valid) return { outcome: 'schema_invalid', ...base, reason: formatSchemaErrors(check.errors, 'answer') };
  return { outcome: 'ok', ...base, output: answer, reason: null };
}

/**
 * Runs one Tirion role headless, as an Omega worker, and returns a plain JSON result. Expected failures (timeout,
 * bad answer, non-zero exit) are values; it throws only for misconfiguration.
 *
 * How it runs: an Omega worker manifest for the role (createRoleManifest) becomes a subagent profile
 * (createDelegatedWorkerAdapterSubagentProfile) with buildTirionArgs as its args. Omega's CommandSubagentRunner runs
 * it in a LocalSandbox rooted at cwd with inheritEnv: false; secretEnv copies USERPROFILE, APPDATA and LOCALAPPDATA
 * from the host; env sets TIRION_SESSION_COST_CAP_USD, SystemRoot (from `env`) and a pinned PATH (tirion.exe's
 * folder, `<ProgramFiles>\PowerShell\7`, `<SystemRoot>\System32`, SystemRoot, then extraPath); commandAllowlist is
 * [tirionExe]. The prompt goes on stdin. The runner's time limit is timeoutSec + 30 s, so Tirion's own --timeout
 * (exit 143) fires first. `signal` is passed to run({ signal }); aborting it stops Tirion. The sandbox is disposed after.
 *
 * Reading the result-json (Tirion's stdout; shape in test/fixtures/run_tirion/sceptic-result.json):
 *   costUsd = usage.turn.estimated_usd_micros / 1e6 (this turn only; null when absent);
 *   modelRequests = model_steps (null when absent); exitCode = the process exit code (null when absent);
 *   the answer = final_text. With `schema`, the answer is structured_output when the result-json has it, else
 *   JSON parsed from final_text (the whole text, else a ```json fence, else the outermost {...}), then checked with
 *   Omega's validateAgainstSchema.
 *
 * @param {object} input
 * @param {'reproducer'|'sceptic'|'fixer'|'reporter'} input.role
 * @param {number} input.issue  Positive integer.
 * @param {string} input.nightId  The night (see sessionIdFor); the session id and the Omega profile id are both
 *   `issue-<issue>-<role>-<nightId>`.
 * @param {string} input.cwd    Absolute path of the worktree; the sandbox root and Tirion's --cd.
 * @param {string} input.prompt Non-empty; sent on stdin.
 * @param {object} [input.schema]  JSON Schema of the answer. Omitted: output is final_text as a string.
 * @param {string} [input.outputSchemaFile]  Also pass the schema to Tirion (`--output-schema @file`). Leave it out on
 *   claude-plan, which refuses the flag.
 * @param {string} input.model  Base model (`--build-base-model`).
 * @param {string} [input.providerProfile]  e.g. 'claude-plan' (`--build-provider-profile`).
 * @param {number} [input.timeoutSec=600]  Positive integer.
 * @param {number} [input.maxRequests=40]  Positive integer.
 * @param {number} input.costCapUsd  Positive finite number, sent as TIRION_SESSION_COST_CAP_USD.
 * @param {string} input.tirionExe  Absolute path of tirion.exe.
 * @param {string[]} [input.denyTools=DEFAULT_DENY_TOOLS[role]]
 * @param {string} [input.mcpConfig=EMPTY_MCP_CONFIG]
 * @param {string} [input.hooksConfig]  As buildTirionArgs.
 * @param {string[]} [input.extraPath=[]]  More absolute folders for the pinned PATH (relative ones are dropped).
 * @param {Record<string, string|undefined>} [input.env=process.env]  Where SystemRoot and ProgramFiles are read.
 * @param {AbortSignal} [input.signal]
 * @param {{ run: (input: object) => Promise<object> }} [input.runner=new CommandSubagentRunner()]  Anything with
 *   Omega's run(input) contract; tests pass a fake that never spawns. It gets { task: prompt, stdin: prompt,
 *   profile, sandbox, cwd, timeoutMs, signal } and must resolve to { status, exitCode, stdout, stderr, timedOut,
 *   cancelled } (Omega's SubagentRunResult).
 * @returns {Promise<{ outcome: 'ok'|'timeout'|'schema_invalid'|'failed', output: unknown, costUsd: number|null,
 *   modelRequests: number|null, exitCode: number|null, reason: string|null }>}  Checked in this order:
 *   'timeout'         exit code 143 (reason 'exit_143'), or the runner timed out (reason 'runner_timeout').
 *   'failed'          cancelled by signal (reason 'cancelled'); a non-zero exit (reason: the result-json's error,
 *                     first line, else stderr's first non-blank line, else 'exit_<code>'); exit 0 but stdout is not
 *                     a JSON object ('result_json_unparseable'); outcome.status not 'completed' (its error, else
 *                     'status_<status>').
 *   'schema_invalid'  with `schema`: no JSON answer ('answer_not_json'), or it fails validation (reason: Omega's
 *                     formatSchemaErrors text, subject 'answer').
 *   'ok'              output is the validated answer (with schema) or final_text ('' when absent); reason null.
 *   output is null unless outcome is 'ok'. costUsd and modelRequests are filled whenever the result-json has them.
 * @throws {TypeError} for misconfiguration: a buildTirionArgs error; tirionExe missing or not absolute; prompt
 *   empty; costCapUsd not a positive finite number; schema not an object; runner without run().
 *
 * @example await runTirion({ role: 'sceptic', issue: 929, nightId: 'night-2026-12-21', cwd: 'C:\\wt\\929', prompt, schema: SCEPTIC_SCHEMA, model: 'claude-sonnet-5-5', providerProfile: 'claude-plan', costCapUsd: 0.5, tirionExe: 'C:\\tirion\\tirion.exe' })
 *   // → { outcome: 'ok', output: { veto: false, reason: 'probe ok' }, costUsd: 0.072196, modelRequests: 1, exitCode: 0, reason: null }
 * @example // the fake runner resolves { status: 'failed', exitCode: 143, stdout: '{"outcome":{"status":"cancelled"}}', stderr: '' }
 *   // → { outcome: 'timeout', output: null, costUsd: null, modelRequests: null, exitCode: 143, reason: 'exit_143' }
 * @example await runTirion({ ..., tirionExe: 'tirion.exe' })   // rejects with TypeError('tirionExe must be an absolute path')
 */
export async function runTirion(input) {
  const {
    role, issue, nightId, cwd, prompt, schema, outputSchemaFile, model, providerProfile, timeoutSec = 600, maxRequests = 40,
    costCapUsd, tirionExe, denyTools, mcpConfig, hooksConfig, extraPath = [], env = process.env, signal,
    runner = new CommandSubagentRunner(),
  } = input ?? {};
  const args = buildTirionArgs({
    role, issue, nightId, cwd, timeoutSec, maxRequests, model, providerProfile, outputSchemaFile, mcpConfig, denyTools,
    hooksConfig,
  });
  checkAbsolute(tirionExe, 'tirionExe');
  checkText(prompt, 'prompt');
  if (typeof costCapUsd !== 'number' || !Number.isFinite(costCapUsd) || costCapUsd <= 0) {
    throw new TypeError('costCapUsd must be a positive finite number');
  }
  if (schema !== undefined && (schema === null || typeof schema !== 'object' || Array.isArray(schema))) {
    throw new TypeError('schema must be an object');
  }
  if (!Array.isArray(extraPath)) throw new TypeError('extraPath must be an array');
  if (typeof runner?.run !== 'function') throw new TypeError('runner must have a run() method');

  const timeoutMs = timeoutSec * 1000 + RUNNER_GRACE_MS;
  const profile = createDelegatedWorkerAdapterSubagentProfile(createRoleManifest({ role, tirionExe }), {
    profileId: sessionIdFor({ issue, role, nightId }),
    args,
    cwd,
    timeoutMs,
  });
  const sandbox = new LocalSandbox({
    mode: 'local',
    root: cwd,
    inheritEnv: false,
    secretEnv: [...PROFILE_ENV],
    env: {
      TIRION_SESSION_COST_CAP_USD: String(costCapUsd),
      SystemRoot: env.SystemRoot ?? 'C:\\Windows',
      PATH: pinnedPath(tirionExe, env, extraPath),
    },
    commandAllowlist: [tirionExe],
    timeoutMs,
  });
  try {
    const run = await runner.run({ task: prompt, stdin: prompt, profile, sandbox, cwd, timeoutMs, signal });
    return interpret(run ?? {}, schema);
  } finally {
    await sandbox.dispose();
  }
}
