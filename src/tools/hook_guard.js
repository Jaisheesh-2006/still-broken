import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUARD_ROLES, guardDiff } from './guard_diff.js';
import { isNightId } from './log.js';

/** The hook's entry script, started by Tirion as `node <HOOK_SCRIPT> ...` for every Edit or Write call. */
export const HOOK_SCRIPT = fileURLToPath(new URL('../cli/hook_guard.js', import.meta.url));

/** Where a night's blocked edits are written, one JSON line each: `<root>/runs/refusals/<nightId>.jsonl`. */
export function refusalsFileFor(root, nightId) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('root must be an absolute path');
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  return path.join(root, 'runs', 'refusals', `${nightId}.jsonl`);
}

const FILE_TOOLS = new Set(['Write', 'Edit', 'write_file', 'apply_patch']);

function linesOf(text, first = 1) {
  return String(text ?? '').split(/\r?\n/).map((line, i) => ({ line: first + i, text: line }));
}

/**
 * Decides one PreToolUse call of a guarded role: the guard_diff rules, applied before the edit happens. Pure.
 *
 * Only file tools are judged: tool_name 'Write', 'Edit', 'write_file' or 'apply_patch'; any other named tool →
 * 'allow'. A tool_name that is missing or not a string → deny 'unreadable_payload' (fail closed; tool null).
 * Tirion's real payloads (checked live 2026-12-20, schema_version 2): a new file is tool_name 'Write' with
 * tool_input { file_path, content }; an edit through apply_patch is tool_name 'Edit' with tool_input { file_path,
 * old_string, new_string, replace_all }; file_path is absolute.
 * tool_input.file_path (absolute, as Tirion's file views give it) must be inside `worktree`, else deny
 * 'outside_worktree'. tool_input.operation 'move_from' or 'move_to' → deny 'move'; 'delete' → a 'delete' change.
 * Otherwise the change is 'modify' with added lines = tool_input.content (Write) or tool_input.new_string (Edit),
 * numbered from 1. That change goes through guardDiff({ role, changes: [change], allowed }); any violation → deny.
 * A payload that is not an object, a file tool without a string file_path, or an edit that is not a delete or a move and
 * has no text to check (neither tool_input.content nor, for Edit and apply_patch, tool_input.new_string is a string) →
 * deny 'unreadable_payload' (fail closed; for the missing text, path is the file's).
 *
 * @param {object} input
 * @param {object} input.payload  The hook's stdin JSON ({ hook_event_name, tool_name, tool_input, ... }).
 * @param {'reproducer'|'fixer'} input.role
 * @param {string} input.worktree  Absolute.
 * @param {string[]} [input.allowed=[]]  As guardDiff's allowed (relative to the worktree, '/'-separated).
 * @returns {{ decision: 'allow'|'deny', tool: string|null, path: string|null, rules: string[], reason: string }}
 *   path: the worktree-relative '/' path (null when unknown or outside); rules: the distinct violation rules (or the
 *   single deny reason above); reason: '' for allow, else 'blocked by the Still Broken? guard: <rules joined by ', '>
 *   (<path>)'.
 * @throws {TypeError} for an unknown role or a worktree that is not absolute.
 * @example checkHookPayload({ role: 'fixer', worktree: 'C:\\w\\issue-929', allowed: [], payload: { tool_name: 'Edit', tool_input: { file_path: 'C:\\w\\issue-929\\sonar-project.properties', new_string: 'x' } } })
 *   // → { decision: 'deny', tool: 'Edit', path: 'sonar-project.properties', rules: ['config_file'], reason: 'blocked by the Still Broken? guard: config_file (sonar-project.properties)' }
 * @example checkHookPayload({ role: 'reproducer', worktree, allowed: ['proof.test.cjs'], payload: { tool_name: 'Write', tool_input: { file_path: `${worktree}\\proof.test.cjs`, content: "test('x', () => {})" } } })
 *   // → { decision: 'allow', tool: 'Write', path: 'proof.test.cjs', rules: [], reason: '' }
 */
export function checkHookPayload(input) {
  const { payload, role, worktree, allowed = [] } = input ?? {};
  if (!GUARD_ROLES.includes(role)) throw new TypeError(`role must be one of ${GUARD_ROLES.join(', ')}`);
  if (typeof worktree !== 'string' || !path.isAbsolute(worktree)) throw new TypeError('worktree must be an absolute path');
  const deny = (tool, rel, rules) => ({
    decision: 'deny', tool, path: rel, rules,
    reason: `blocked by the Still Broken? guard: ${rules.join(', ')} (${rel ?? 'unknown path'})`,
  });
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return deny(null, null, ['unreadable_payload']);
  if (typeof payload.tool_name !== 'string') return deny(null, null, ['unreadable_payload']);
  const tool = payload.tool_name;
  if (!FILE_TOOLS.has(tool)) return { decision: 'allow', tool, path: null, rules: [], reason: '' };
  const toolInput = payload.tool_input ?? {};
  if (typeof toolInput.file_path !== 'string' || toolInput.file_path === '') return deny(tool, null, ['unreadable_payload']);
  const relative = path.relative(path.resolve(worktree), path.resolve(worktree, toolInput.file_path));
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return deny(tool, null, ['outside_worktree']);
  }
  const rel = relative.split(path.sep).join('/');
  if (toolInput.operation === 'move_from' || toolInput.operation === 'move_to') return deny(tool, rel, ['move']);
  const text = tool === 'Edit' || tool === 'apply_patch' ? toolInput.new_string ?? toolInput.content : toolInput.content;
  if (toolInput.operation !== 'delete' && typeof text !== 'string') return deny(tool, rel, ['unreadable_payload']);
  const change = toolInput.operation === 'delete'
    ? { path: rel, kind: 'delete', added: [] }
    : { path: rel, kind: 'modify', added: linesOf(text) };
  const checked = guardDiff({ role, changes: [change], allowed });
  if (checked.ok) return { decision: 'allow', tool, path: rel, rules: [], reason: '' };
  return deny(tool, rel, [...new Set(checked.violations.map((v) => v.rule))]);
}

/**
 * The `--hooks-config` document for one guarded role: a PreToolUse hook on Tirion's file views ('Edit|Write') that
 * runs `<nodeExe> HOOK_SCRIPT --role <role> --worktree <worktree> --log <logFile> [--allow <path>]...` directly (an
 * args array, never a shell) and blocks the call when it fails. Pure.
 * @param {{ role: 'reproducer'|'fixer', worktree: string, logFile: string, issue: number, allowed?: string[],
 *   nodeExe?: string }} input  worktree, logFile and nodeExe (default process.execPath) absolute.
 * @returns {string} JSON: { hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ id: 'still-broken-guard',
 *   command: nodeExe, args: [HOOK_SCRIPT, '--role', role, '--issue', String(issue), '--worktree', worktree, '--log',
 *   logFile, ...allowed.flatMap((p) => ['--allow', p])], onFailure: 'block', timeout: 30 }] }] } }.
 * @throws {TypeError} for an unknown role, a path that is not absolute, a bad issue or allowed.
 * @example JSON.parse(hooksConfigFor({ role: 'fixer', issue: 929, worktree: 'C:\\w', logFile: 'C:\\r\\n.jsonl' })).hooks.PreToolUse[0].matcher  // → 'Edit|Write'
 */
export function hooksConfigFor(input) {
  const { role, issue, worktree, logFile, allowed = [], nodeExe = process.execPath } = input ?? {};
  if (!GUARD_ROLES.includes(role)) throw new TypeError(`role must be one of ${GUARD_ROLES.join(', ')}`);
  if (!Number.isInteger(issue) || issue <= 0) throw new TypeError('issue must be a positive integer');
  for (const [name, value] of [['worktree', worktree], ['logFile', logFile], ['nodeExe', nodeExe]]) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw new TypeError(`${name} must be an absolute path`);
  }
  if (!Array.isArray(allowed) || !allowed.every((p) => typeof p === 'string' && p !== '')) throw new TypeError('allowed must be an array of strings');
  const args = [HOOK_SCRIPT, '--role', role, '--issue', String(issue), '--worktree', worktree, '--log', logFile,
    ...allowed.flatMap((p) => ['--allow', p])];
  return JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Edit|Write', hooks: [{ id: 'still-broken-guard', command: nodeExe, args, onFailure: 'block', timeout: 30 }] }] },
  });
}

function parseHookArgs(argv) {
  const out = { allowed: [] };
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (value === undefined) return null;
    if (flag === '--role') out.role = value;
    else if (flag === '--issue') out.issue = Number(value);
    else if (flag === '--worktree') out.worktree = value;
    else if (flag === '--log') out.log = value;
    else if (flag === '--allow') out.allowed.push(value);
    else return null;
  }
  return out;
}

/**
 * The hook command's whole job, given its arguments and stdin, with the side effects injected. On a deny it appends
 * one JSON line to the log file: { at: <ISO time>, issue, role, tool, path, rules } (folder created), and the exit
 * code 2 makes Tirion refuse the call with stderr as the reason.
 * @param {object} input
 * @param {string[]} input.argv  As hooksConfigFor's args after HOOK_SCRIPT.
 * @param {string} input.stdinText  The PreToolUse payload.
 * @param {() => number} [input.now=Date.now]
 * @param {(file: string, text: string) => Promise<void>} [input.appendText]  Default: mkdir + fs appendFile.
 * @returns {Promise<{ exitCode: 0|2, stderr: string }>}  0 with stderr '' for allow; 2 with the reason for deny.
 *   Arguments that don't parse (unknown flag, missing value, bad role, issue or paths) or stdin that is not JSON →
 *   2, stderr 'blocked by the Still Broken? guard: unreadable_payload (...)' or 'blocked by the Still Broken? guard:
 *   bad_hook_arguments', so the call is refused (fail closed); a log write failure still denies.
 * @example await runHookGuard({ argv: ['--role', 'fixer', '--issue', '929', '--worktree', 'C:\\w', '--log', 'C:\\r\\n.jsonl'], stdinText: '{"tool_name":"Edit","tool_input":{"file_path":"C:\\\\w\\\\.github\\\\x.yml","new_string":"a"}}' })
 *   // → { exitCode: 2, stderr: 'blocked by the Still Broken? guard: config_file (.github/x.yml)' }
 */
export async function runHookGuard(input) {
  const {
    argv, stdinText, now = Date.now,
    appendText = async (file, text) => {
      await mkdir(path.dirname(file), { recursive: true });
      await appendFile(file, text, 'utf8');
    },
  } = input ?? {};
  const args = Array.isArray(argv) ? parseHookArgs(argv) : null;
  const valid = args && GUARD_ROLES.includes(args.role) && Number.isInteger(args.issue) && args.issue > 0
    && typeof args.worktree === 'string' && path.isAbsolute(args.worktree)
    && typeof args.log === 'string' && path.isAbsolute(args.log);
  if (!valid) return { exitCode: 2, stderr: 'blocked by the Still Broken? guard: bad_hook_arguments' };
  let payload;
  try {
    payload = JSON.parse(String(stdinText ?? ''));
  } catch {
    payload = null;
  }
  const decided = checkHookPayload({ payload, role: args.role, worktree: args.worktree, allowed: args.allowed });
  if (decided.decision === 'allow') return { exitCode: 0, stderr: '' };
  const line = JSON.stringify({
    at: new Date(now()).toISOString(), issue: args.issue, role: args.role, tool: decided.tool, path: decided.path, rules: decided.rules,
  });
  try {
    await appendText(args.log, `${line}\n`);
  } catch {
    // The refusal still stands when it can't be logged.
  }
  return { exitCode: 2, stderr: decided.reason };
}
