import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { FileOmegaAuditLogStore } from '@future-agi/omega-core';
import { auditChainPaths, auditKey } from '../tools/audit_chain.js';
import { isNightId } from '../tools/log.js';
import { chainFingerprints, compareLog, logLines } from '../tools/log_chain.js';
import { isEntryPoint, projectDirs } from './common.js';

/**
 * The chain directory of one night: `<root>/runs/audit/<nightId>`. Pure.
 * @param {string} root
 * @param {string} nightId  log.js's isNightId: /^[A-Za-z0-9][A-Za-z0-9._-]*$/, at most 64 characters.
 * @returns {string}
 * @throws {TypeError} for an invalid nightId.
 * @example auditDir('C:/repo', 'night-2026-12-19') // → path.join('C:/repo', 'runs', 'audit', 'night-2026-12-19')
 */
export function auditDir(root, nightId) {
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  return path.join(projectDirs(root).runsDir, 'audit', nightId);
}

/**
 * The readable log of one night: `<root>/runs/<nightId>.log` (where appendLog writes it). Pure.
 * @param {string} root
 * @param {string} nightId  As auditDir.
 * @returns {string}
 * @throws {TypeError} for an invalid nightId.
 * @example nightLogFile('C:/repo', 'night-2026-12-19') // → path.join('C:/repo', 'runs', 'night-2026-12-19.log')
 */
export function nightLogFile(root, nightId) {
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  return path.join(projectDirs(root).runsDir, `${nightId}.log`);
}

/**
 * Parses `npm run verify-log -- <nightId>` or `npm run verify-log -- --dir <chainDir> [--log <logFile>]`. Pure.
 * @param {string[]} argv  The arguments after the script name.
 * @returns {{ ok: true, options: { nightId: string|null, dir: string|null, log: string|null } }
 *   | { ok: false, error: string }}
 *   Exactly one of nightId / dir is non-null; log is non-null only with dir. ok false (non-empty error) when: neither
 *   or both of nightId and dir are given; more than one positional; --dir or --log has no value; --log without --dir
 *   ('--log needs --dir'); an unknown flag; the nightId fails log.js's isNightId (pattern above, at most 64 characters).
 * @example parseVerifyLogArgs(['night-2026-12-19']) // → { ok: true, options: { nightId: 'night-2026-12-19', dir: null, log: null } }
 * @example parseVerifyLogArgs(['--dir', 'C:/tmp/chain', '--log', 'C:/tmp/n.log']) // → { ok: true, options: { nightId: null, dir: 'C:/tmp/chain', log: 'C:/tmp/n.log' } }
 * @example parseVerifyLogArgs([]) // → { ok: false, error: 'give a nightId or --dir <path>' }
 */
export function parseVerifyLogArgs(argv) {
  const positionals = [];
  const flags = { '--dir': null, '--log': null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    if (!Object.hasOwn(flags, arg)) return { ok: false, error: `unknown flag ${arg}` };
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--') || value === '') return { ok: false, error: `${arg} needs a value` };
    flags[arg] = value;
    i += 1;
  }
  const dir = flags['--dir'];
  const log = flags['--log'];
  if (positionals.length > 1) return { ok: false, error: 'expected one nightId only' };
  const nightId = positionals[0] ?? null;
  if (nightId === null && dir === null) return { ok: false, error: 'give a nightId or --dir <path>' };
  if (nightId !== null && dir !== null) return { ok: false, error: 'give a nightId or --dir, not both' };
  if (log !== null && dir === null) return { ok: false, error: '--log needs --dir' };
  if (nightId !== null && !isNightId(nightId)) return { ok: false, error: `invalid nightId: ${nightId}` };
  return { ok: true, options: { nightId, dir, log } };
}

/**
 * Verifies the audit chain in `dir` read-only, with Omega's own `new FileOmegaAuditLogStore(<dir>/audit.json, key)
 * .verifyChain()` (HMAC linkage of every entry, then the height against the signed `.anchor` file), then checks the
 * readable log (`logFile`, what judges read) against it. Prints two lines when the chain is valid, one otherwise.
 * Nothing is written.
 *
 * The log check runs only when the chain is valid. The log's lines are log_chain's logLines: its text split on '\n'
 * (the empty piece after the final '\n' is not a line), with one trailing '\r' dropped from each line, so a CRLF copy
 * of an untouched log (a Windows checkout) still matches; nothing else is trimmed, so a second '\r', a '\r' inside a
 * line or a space counts as an edit. Line i (1-based) must hash
 * (sha256 hex of its UTF-8 text) to chain entry i-1's `authorization.fingerprint` (entries in audit.json order), and
 * the line count must equal the chain length. The first problem found wins: 'line_mismatch' (line i's hash differs;
 * lines are compared up to the shorter count), else 'extra_line' (more lines than entries; line = entries + 1), else
 * 'missing_line' (fewer lines than entries; line = lines + 1).
 *
 * Break reasons are Omega's (OMEGA_AUDIT_CHAIN_BREAK_REASONS): 'hash_mismatch' (an entry's content was edited, the
 * ledger is not valid JSON, an entry is unkeyed, or the key is wrong: then the break is at index 0),
 * 'previous_hash_mismatch' (an entry was removed or reordered in the middle), 'length_anchor_mismatch' (the newest
 * entries were cut, or the anchor file is missing or doesn't authenticate; its index is then the ledger's length,
 * one past the last entry, and its entryId names the anchored head).
 *
 * @param {object} input
 * @param {string} input.dir  Chain directory, e.g. auditDir(root, nightId).
 * @param {string|Buffer|undefined} input.key  The HMAC key (AUDIT_LOG_KEY).
 * @param {string|null} [input.logFile=null]  The night's readable log, e.g. nightLogFile(root, nightId). null or
 *   absent: the chain is checked alone, and the second line says so.
 * @param {(line: string) => void} [input.print=console.log]
 * @param {typeof FileOmegaAuditLogStore} [input.Store=FileOmegaAuditLogStore]  Injected for tests.
 * @returns {Promise<{ exitCode: 0|1|2, ok: boolean, length: number, firstBreak: null|{ index: number, entryId: string,
 *   reason: string, message: string }, log: null|{ file: string, lines: number, ok: boolean,
 *   firstMismatch: null|{ line: number, reason: 'line_mismatch'|'extra_line'|'missing_line' } }, error: string|null }>}
 *   Plain JSON. log is null unless the chain was valid and logFile was given.
 *   - chain valid, log matches → exitCode 0, ok true; prints 'audit chain valid: <length> entries (<file>)', then
 *     'log matches the chain: <lines> lines (<logFile>)'.
 *   - chain valid, no logFile → exitCode 0, ok true, log null; prints the valid line, then
 *     'log not checked: no log file given, chain only'.
 *   - chain valid, log differs → exitCode 1, ok false, firstBreak null, log.ok false; prints the valid line, then one of
 *     'log INVALID: line <line> does not match chain entry <line - 1> (line_mismatch) (<logFile>)',
 *     'log INVALID: <lines> lines, <length> entries; line <line> has no entry (extra_line) (<logFile>)',
 *     'log INVALID: <lines> lines, <length> entries; line <line> is missing (missing_line) (<logFile>)'.
 *   - chain invalid → exitCode 1, ok false, firstBreak = Omega's first break, log null; prints
 *     'audit chain INVALID: <length> entries; first break at index <index> (<entryId>): <reason>: <message>'.
 *   - misconfigured → exitCode 2, ok false, length 0, firstBreak null, log null, error one of 'missing_key' (key
 *     undefined, null or ''), 'bad_key' (fails auditKey, e.g. shorter than 16 bytes), 'missing_dir' (dir not a
 *     non-empty string or does not exist), 'missing_ledger' (no <dir>/audit.json), 'missing_log' (logFile given but not
 *     a non-empty string, or no such file); checked in that order; prints 'error: <error>'. The Store is not called.
 * @example await verifyLog({ dir: 'runs/audit/night-2026-12-19', key: process.env.AUDIT_LOG_KEY, logFile: 'runs/night-2026-12-19.log' })
 *   // prints 'audit chain valid: 42 entries (…audit.json)' and 'log matches the chain: 42 lines (runs/night-2026-12-19.log)'
 *   // → { exitCode: 0, ok: true, length: 42, firstBreak: null, log: { file: 'runs/night-2026-12-19.log', lines: 42, ok: true, firstMismatch: null }, error: null }
 * @example // line 3 of the log edited → { exitCode: 1, ok: false, log: { lines: 42, ok: false, firstMismatch: { line: 3, reason: 'line_mismatch' }, … }, … }
 * @example await verifyLog({ dir, key: undefined }) // prints 'error: missing_key' → { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error: 'missing_key' }
 */
export async function verifyLog(input) {
  const { dir, key, logFile = null, print = console.log, Store = FileOmegaAuditLogStore } = input ?? {};
  const fail = (error) => {
    print(`error: ${error}`);
    return { exitCode: 2, ok: false, length: 0, firstBreak: null, log: null, error };
  };
  if (key === undefined || key === null || key === '') return fail('missing_key');
  let signingKey;
  try {
    signingKey = auditKey(key);
  } catch {
    return fail('bad_key');
  }
  if (typeof dir !== 'string' || dir === '' || !existsSync(dir)) return fail('missing_dir');
  const { file } = auditChainPaths(dir);
  if (!existsSync(file)) return fail('missing_ledger');
  if (logFile !== null && (typeof logFile !== 'string' || logFile === '' || !existsSync(logFile))) return fail('missing_log');

  const result = await new Store(file, signingKey).verifyChain();
  if (!result.ok) {
    const { index, entryId, reason, message } = result.firstBreak;
    print(`audit chain INVALID: ${result.length} entries; first break at index ${index} (${entryId}): ${reason}: ${message}`);
    return { exitCode: 1, ok: false, length: result.length, firstBreak: { index, entryId, reason, message }, log: null, error: null };
  }
  print(`audit chain valid: ${result.length} entries (${file})`);
  const valid = { exitCode: 0, ok: true, length: result.length, firstBreak: null, error: null };
  if (logFile === null) {
    print('log not checked: no log file given, chain only');
    return { ...valid, log: null };
  }
  const lines = logLines(await readFile(logFile, 'utf8'));
  // audit.json order is the chain's order (verifyChain has checked the links); Omega's list() sorts newest first.
  const firstMismatch = compareLog(lines, chainFingerprints(await readFile(file, 'utf8')));
  const log = { file: logFile, lines: lines.length, ok: firstMismatch === null, firstMismatch };
  if (firstMismatch === null) {
    print(`log matches the chain: ${lines.length} lines (${logFile})`);
    return { ...valid, log };
  }
  const { line, reason } = firstMismatch;
  const counts = `${lines.length} lines, ${result.length} entries`;
  const detail = {
    line_mismatch: `line ${line} does not match chain entry ${line - 1}`,
    extra_line: `${counts}; line ${line} has no entry`,
    missing_line: `${counts}; line ${line} is missing`,
  }[reason];
  print(`log INVALID: ${detail} (${reason}) (${logFile})`);
  return { ...valid, exitCode: 1, ok: false, log };
}

if (isEntryPoint(import.meta.url)) {
  const parsed = parseVerifyLogArgs(process.argv.slice(2));
  if (parsed.ok) {
    const { nightId } = parsed.options;
    const dir = parsed.options.dir ?? auditDir(process.cwd(), nightId);
    const logFile = nightId === null ? parsed.options.log : nightLogFile(process.cwd(), nightId);
    const result = await verifyLog({ dir, key: process.env.AUDIT_LOG_KEY, logFile });
    process.exitCode = result.exitCode;
  } else {
    console.error(`usage: npm run verify-log -- <nightId> | --dir <chainDir> [--log <logFile>]\n${parsed.error}`);
    process.exitCode = 2;
  }
}
