import path from 'node:path';
import { defaultRun, minimalEnv } from './worktree.js';

export const PROCESS_QUERY =
  'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress';
const TIRION_EXE = /^tirion(\.exe)?$/i;
const GONE = /not found|no running instance|could not be found|not running/i;
const TASKKILL_NOT_FOUND = 128;

/** First token of a Windows command line (quoted or not), as a bare file name. */
function exeName(commandLine) {
  const trimmed = commandLine.trim();
  const token = trimmed.startsWith('"') ? trimmed.slice(1).split('"')[0] : trimmed.split(/\s+/)[0];
  return path.win32.basename(token ?? '');
}

function isTirion(proc) {
  if (typeof proc.Name === 'string' && TIRION_EXE.test(proc.Name)) return true;
  return typeof proc.CommandLine === 'string' && TIRION_EXE.test(exeName(proc.CommandLine));
}

/** Parses ConvertTo-Json output: one object, an array, or nothing. Keeps entries with an integer ProcessId. */
function parseProcesses(stdout) {
  const text = String(stdout ?? '').trim();
  if (text === '') return [];
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`process list is not JSON: ${error.message}`, { cause: error });
  }
  const list = Array.isArray(data) ? data : [data];
  return list.filter((p) => p !== null && typeof p === 'object' && Number.isSafeInteger(p.ProcessId));
}

/** Runs PROCESS_QUERY with pwsh; if pwsh cannot start (ENOENT/EACCES, e.g. a Store app alias), with powershell.exe. */
async function listProcesses(run, options) {
  const args = ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY];
  try {
    return await run('pwsh', args, options);
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'EACCES') throw error;
    return run('powershell.exe', args, options);
  }
}

/** selfPid plus every ancestor reachable through ParentProcessId (cycle-safe). */
function protectedPids(processes, selfPid) {
  const parentOf = new Map(processes.map((p) => [p.ProcessId, p.ParentProcessId]));
  const safe = new Set();
  let pid = selfPid;
  while (Number.isSafeInteger(pid) && pid > 0 && !safe.has(pid)) {
    safe.add(pid);
    pid = parentOf.get(pid);
  }
  return safe;
}

/**
 * DESTRUCTIVE (risk: high): force-kills leftover night-run Tirion processes and their child process trees.
 * Matches by command line, NEVER by image name alone, so the user's own interactive Tirion session survives.
 * @param {object} [input]
 * @param {(file: string, args: string[], options: object) => Promise<{code: number|null, stdout: string, stderr: string}>}
 *   [input.run=defaultRun]  Process runner (see worktree.defaultRun); resolves for every exit code.
 * @param {string} [input.pattern='--session-id issue-']  Case-sensitive substring the CommandLine must contain.
 *   Must be a non-empty string that includes 'issue-' (so it cannot be widened to match everything).
 * @param {number} [input.selfPid=process.pid]  This process; it and all its ancestors are never killed.
 * @returns {Promise<{ found: Array<{ pid: number, commandLine: string }>, killed: number[],
 *   failed: Array<{ pid: number, reason: string }> }>}
 *   found: every matching process, in listing order. killed: pids that taskkill ended or that were already gone.
 *   failed: pids taskkill could not end, reason = its trimmed stderr (or stdout, or 'exit <code>').
 *   found.length === killed.length + failed.length.
 * Rules:
 * 1. Lists processes once with run('pwsh', ['-NoProfile', '-NonInteractive', '-Command', PROCESS_QUERY], { env, ... }),
 *    env = minimalEnv(process.env). If that run rejects with code 'ENOENT' or 'EACCES' (pwsh missing, or only a Store
 *    app alias that cannot be spawned), the same call is made once with 'powershell.exe' instead. Its stdout is JSON: an array, a single object, or empty (→ no processes).
 *    Entries without an integer ProcessId are ignored; CommandLine may be null (such a process never matches).
 * 2. A process matches when ALL hold: CommandLine is a string containing pattern; it is Tirion — Name is 'tirion' or
 *    'tirion.exe' (any case), or the command line's first token's file name is; its pid is not selfPid nor an ancestor
 *    of selfPid (walking ParentProcessId in the listing).
 * 3. For each match: run('taskkill', ['/PID', String(pid), '/T', '/F'], { env, ... }). Exit 0 → killed. Exit 128, or
 *    output saying the process was not found / no running instance → killed (already gone, e.g. ended with its parent's
 *    tree). Any other exit → failed.
 * @throws {TypeError} pattern not a non-empty string or missing 'issue-'; selfPid not a positive integer; run not a function.
 * @throws {Error} (rejects) the listing exits non-zero or its stdout is not JSON; run resolves to a non-object;
 *   run rejects (any other error, or the powershell.exe fallback also rejects: that error is passed through).
 * @example await killLeftovers()  // nothing left over → { found: [], killed: [], failed: [] }
 * @example await killLeftovers({ run })  // one stuck 'tirion.exe --session-id issue-929-sceptic ...' with pid 4242
 *   // → { found: [{ pid: 4242, commandLine: 'tirion.exe --session-id issue-929-sceptic ...' }], killed: [4242], failed: [] }
 * @example await killLeftovers({ pattern: '--session-id' })  // throws TypeError: pattern must include 'issue-'
 */
export async function killLeftovers(input) {
  const { run = defaultRun, pattern = '--session-id issue-', selfPid = process.pid } = input ?? {};
  if (typeof run !== 'function') throw new TypeError('run must be a function');
  if (typeof pattern !== 'string' || pattern.trim() === '') throw new TypeError('pattern must be a non-empty string');
  if (!pattern.includes('issue-')) throw new TypeError("pattern must include 'issue-'");
  if (!Number.isSafeInteger(selfPid) || selfPid <= 0) throw new TypeError('selfPid must be a positive integer');

  const options = { env: minimalEnv(process.env), windowsHide: true, timeout: 60000 };
  const listing = await listProcesses(run, options);
  if (listing === null || typeof listing !== 'object') throw new Error('run must resolve to { code, stdout, stderr }');
  if (listing.code !== 0) throw new Error(`process listing failed (exit ${listing.code}): ${String(listing.stderr ?? '').trim()}`);

  const processes = parseProcesses(listing.stdout);
  const safe = protectedPids(processes, selfPid);
  const found = processes
    .filter((p) => typeof p.CommandLine === 'string' && p.CommandLine.includes(pattern))
    .filter((p) => isTirion(p) && !safe.has(p.ProcessId))
    .map((p) => ({ pid: p.ProcessId, commandLine: p.CommandLine }));

  const killed = [];
  const failed = [];
  for (const { pid } of found) {
    const result = await run('taskkill', ['/PID', String(pid), '/T', '/F'], options);
    if (result === null || typeof result !== 'object') throw new Error('run must resolve to { code, stdout, stderr }');
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.code === 0 || result.code === TASKKILL_NOT_FOUND || GONE.test(output)) {
      killed.push(pid);
    } else {
      const reason = String(result.stderr ?? '').trim() || String(result.stdout ?? '').trim() || `exit ${result.code}`;
      failed.push({ pid, reason });
    }
  }
  return { found, killed, failed };
}
