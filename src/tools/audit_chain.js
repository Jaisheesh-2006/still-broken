import { randomBytes } from 'node:crypto';
import { link, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  OMEGA_OPERATION_AUTHORIZATION_PROTOCOL,
  auditChainAnchorPath,
  auditChainExtendsAnchor,
  makeAuditChainAnchor,
  makeEntry,
  readAuditChainAnchor,
} from '@future-agi/omega-core';
import { sha256 } from './log_chain.js';
import { renameWithRetry } from './rename_retry.js';

/** The ledger file's name inside a chain directory (Omega's FileOmegaAuditLogStore reads this path). */
export const AUDIT_FILE = 'audit.json';
/** The smallest HMAC key accepted, in bytes (UTF-8 bytes for a string key). */
export const MIN_KEY_BYTES = 16;
const STEP = /^\S+$/;

/**
 * The paths of the chain kept in `dir`, exactly as Omega's FileOmegaAuditLogStore names them. Pure.
 * @param {string} dir  Non-empty.
 * @returns {{ file: string, anchor: string, lock: string }} file = path.join(dir, 'audit.json');
 *   anchor = file + '.anchor' (Omega's auditChainAnchorPath); lock = file + '.lock' (the lock Omega's own writer uses).
 * @throws {TypeError} when dir is not a non-empty string.
 * @example auditChainPaths('runs/audit/night-2026-12-19')
 *   // → { file: 'runs/audit/night-2026-12-19/audit.json', anchor: '…/audit.json.anchor', lock: '…/audit.json.lock' } (path.join separators)
 */
export function auditChainPaths(dir) {
  if (typeof dir !== 'string' || dir === '') throw new TypeError('dir must be a non-empty string');
  const file = path.join(dir, AUDIT_FILE);
  return { file, anchor: auditChainAnchorPath(file), lock: `${file}.lock` };
}

/**
 * Turns a key into the Buffer Omega signs with.
 * @param {string|Buffer} key  A string (taken as UTF-8) or a Buffer, at least MIN_KEY_BYTES bytes.
 * @returns {Buffer}
 * @throws {TypeError} for any other type or a shorter key.
 * @example auditKey('0123456789abcdef') // → <Buffer 30 31 … 66> (16 bytes)
 */
export function auditKey(key) {
  let buffer;
  if (typeof key === 'string') buffer = Buffer.from(key, 'utf8');
  else if (Buffer.isBuffer(key)) buffer = Buffer.from(key);
  else throw new TypeError('key must be a string or a Buffer');
  if (buffer.length < MIN_KEY_BYTES) throw new TypeError(`key must be at least ${MIN_KEY_BYTES} bytes`);
  return buffer;
}

function isEntry(value) {
  // Same structural filter as FileOmegaAuditLogStore.readFromDisk, so both see the same entries.
  return value !== null && typeof value === 'object' && typeof value.entryId === 'string'
    && typeof value.recordedAt === 'string' && typeof value.authorization === 'object' && value.authorization !== null
    && (value.hash === undefined || typeof value.hash === 'string')
    && (value.previousHash === undefined || value.previousHash === null || typeof value.previousHash === 'string');
}

async function readEntries(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`audit ledger ${file} is not valid JSON: ${error.message}`, { cause: error });
  }
  let records = [];
  if (Array.isArray(raw)) records = raw;
  else if (raw && typeof raw === 'object' && Array.isArray(raw.entries)) records = raw.entries;
  return records.filter(isEntry);
}

/**
 * temp → fsync → rename. No directory fsync: it throws EPERM on Windows (the reason this module exists). The rename is
 * retried on EPERM/EACCES/EBUSY (renameWithRetry), because Defender or the indexer briefly holds audit.json open
 * (trial-2026-12-20c stopped twice with log_failed on it).
 */
async function writeDurably(target, text, tempName) {
  const temp = `${target}.${tempName}.tmp`;
  try {
    const handle = await open(temp, 'w');
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

/**
 * process.kill(pid, 0) succeeds: the process exists and is ours. ESRCH means no such process. EPERM means it exists but
 * belongs to another user: a night runs as the current user, so it is not a night (Windows reuses PIDs, often for
 * system processes, after a reboot) and counts as dead.
 */
function defaultIsProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** When this machine booted, in epoch ms (from os.uptime()). */
function defaultBootTime() {
  return Date.now() - os.uptime() * 1000;
}

function lockHeld(message, extra = {}) {
  return Object.assign(new Error(message), { code: 'EAUDITLOCKED', ...extra });
}

async function createExclusive(file, body) {
  try {
    await writeFile(file, body, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

async function readOrNull(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Puts a lock we moved aside by mistake back under its name, without overwriting a lock created meanwhile. */
async function restoreLock(aside, lock) {
  try {
    await link(aside, lock);
  } catch (error) {
    if (error.code !== 'EEXIST') await rename(aside, lock).catch(() => undefined);
  }
  await rm(aside, { force: true });
}

/**
 * Takes a single-holder lock file, as audit chains and the night do (`<chain>/audit.json.lock`, `runs/state/night.lock`).
 *
 * The lock file holds `{ pid, startedAt }` + '\n' (startedAt = new Date(now()).toISOString()) and is created
 * exclusively ('wx'). When it already exists, its holder is read:
 *   - not JSON, or pid not a positive integer → Error code 'EAUDITLOCKED' ('... is unreadable; if no writer runs,
 *     remove it'); the file is left alone.
 *   - alive → Error code 'EAUDITLOCKED' with `pid` (the holder's); the file is left alone. Alive means startedAt is a
 *     date at or after bootTime AND isProcessAlive(pid) is true.
 *   - dead (startedAt before bootTime, i.e. written before this boot; or isProcessAlive(pid) false) → taken over:
 *     the file is renamed to a unique `<lock>.stale-<pid>-<12 hex>` name, checked to still hold the text that was judged
 *     dead, removed, and a new lock is created 'wx'. Another opener won when: that rename fails with ENOENT; the moved
 *     file no longer holds the dead holder's text (it is put back under the lock's name); or the create finds the file
 *     (EEXIST). Each gives Error code 'EAUDITLOCKED'. So two openers racing on one dead lock give one holder and one
 *     'EAUDITLOCKED', never two holders.
 * A lock that disappears between the first create and the read is created again once; if that fails it is
 * 'EAUDITLOCKED'. Other fs errors pass through. The lock's folder must exist.
 *
 * @param {object} input
 * @param {string} input.lock  Path of the lock file. Non-empty.
 * @param {number} [input.pid=process.pid]  Positive integer, written into the lock.
 * @param {() => number} [input.now=Date.now]  Epoch ms for startedAt.
 * @param {(pid: number) => boolean} [input.isProcessAlive]  Default: process.kill(pid, 0) succeeds (EPERM, a process
 *   of another user, counts as dead: nights run as the current user).
 * @param {number} [input.bootTime]  Epoch ms of this boot. Default Date.now() - os.uptime() * 1000.
 * @returns {Promise<{ file: string, pid: number, startedAt: string, release: () => Promise<void> }>}
 *   release() removes the lock file (once; later calls do nothing; a missing file is fine).
 * @throws {TypeError} for a bad lock, pid, now, isProcessAlive or bootTime (nothing created).
 * @throws {Error} code 'EAUDITLOCKED' as above.
 * @example const held = await takeLock({ lock: 'runs/state/night.lock' }); ...; await held.release();
 * @example // lock holds { pid: 999999, startedAt: '2026-12-18T00:00:00.000Z' } and pid 999999 is gone → taken over
 * @example // lock holds this process's pid and a startedAt after boot → rejects with code 'EAUDITLOCKED', pid
 */
export async function takeLock(input) {
  const {
    lock, pid = process.pid, now = Date.now, isProcessAlive = defaultIsProcessAlive, bootTime = defaultBootTime(),
  } = input ?? {};
  if (typeof lock !== 'string' || lock === '') throw new TypeError('lock must be a non-empty string');
  if (!Number.isInteger(pid) || pid <= 0) throw new TypeError('pid must be a positive integer');
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  if (typeof isProcessAlive !== 'function') throw new TypeError('isProcessAlive must be a function');
  if (typeof bootTime !== 'number' || !Number.isFinite(bootTime)) throw new TypeError('bootTime must be a finite number');
  const startedAt = new Date(now()).toISOString();
  const body = `${JSON.stringify({ pid, startedAt })}\n`;
  let released = false;
  const held = {
    file: lock, pid, startedAt,
    release: async () => {
      if (released) return;
      released = true;
      await rm(lock, { force: true });
    },
  };
  if (await createExclusive(lock, body)) return held;

  const text = await readOrNull(lock);
  if (text === null) {
    if (await createExclusive(lock, body)) return held;
    throw lockHeld(`lock ${lock} was taken by another opener`);
  }
  let holder;
  try {
    holder = JSON.parse(text);
  } catch {
    holder = null;
  }
  if (!holder || !Number.isInteger(holder.pid) || holder.pid <= 0) {
    throw lockHeld(`lock ${lock} is unreadable; if no writer runs, remove it`);
  }
  const holderStart = Date.parse(holder.startedAt);
  const beforeBoot = Number.isFinite(holderStart) && holderStart < bootTime;
  if (!beforeBoot && isProcessAlive(holder.pid)) {
    throw lockHeld(`lock ${lock} is held by live process ${holder.pid}; if no night runs, remove it`, { pid: holder.pid });
  }

  // The holder is dead (a killed night, or a lock from before this boot): move it aside, then create ours.
  const aside = `${lock}.stale-${pid}-${randomBytes(6).toString('hex')}`;
  try {
    await rename(lock, aside);
  } catch (error) {
    if (error.code === 'ENOENT') throw lockHeld(`lock ${lock} was taken over by another opener`);
    throw error;
  }
  if ((await readOrNull(aside)) !== text) {
    await restoreLock(aside, lock);
    throw lockHeld(`lock ${lock} was taken over by another opener`);
  }
  await rm(aside, { force: true });
  if (!(await createExclusive(lock, body))) throw lockHeld(`lock ${lock} was taken by another opener`);
  return held;
}

/**
 * Opens the tamper-evident audit chain in `dir` for appending, as its only writer. One entry per `runs/` log line.
 *
 * On disk (exactly the layout of Omega's FileOmegaAuditLogStore at path `<dir>/audit.json`, so
 * `new FileOmegaAuditLogStore(file, key).verifyChain()` verifies it):
 *   - `<dir>/audit.json`: `{ "version": 1, "entries": [...] }` + '\n' (JSON.stringify with 2-space indent). Each entry is
 *     Omega's makeEntry(authorization, index, { recordedAt }, previousHash, key, anchored = true): fields entryId
 *     ('audit-<index padded to 12>-<first 12 hex of fingerprint>'), recordedAt, authorization, previousHash, alg
 *     'hmac-sha256', anchored true, hash.
 *   - `<dir>/audit.json.anchor`: Omega's makeAuditChainAnchor({ length, headHash, headEntryId, writtenAt }, key),
 *     rewritten after every append. Both files are written temp → fsync → rename, WITHOUT the directory fsync
 *     Omega's own record() does (it throws EPERM on Windows).
 *   - `<dir>/audit.json.lock`: `{ pid, startedAt }`, held from open until close().
 * The authorization of each entry (an OmegaOperationAuthorization):
 *   { protocol: 'omega-operation-authorization/v0', authorizationId: 'log-line-<index>',
 *     fingerprint: sha256 hex of `line` (UTF-8, exactly as given, no newline added), at: recordedAt,
 *     principalId, action: step, resource: 'issue' (or 'night' when issue is null),
 *     resourceId: String(issue) (absent when issue is null), decision: 'allow', reasons: ['runs log line'] }
 *   with recordedAt = new Date(now()).toISOString() at the moment of the append.
 *
 * Resuming: opening an existing chain continues it (the next index and previousHash come from the ledger on disk).
 * Every append re-reads the ledger from disk first, as Omega's writer does, so an on-disk edit is never silently
 * overwritten. Like Omega's commitHeight, the anchor is only advanced while the ledger still extends the standing
 * anchor (the taller of the one on disk and the one this writer last wrote) and the anchor on disk authenticates;
 * otherwise the entry is still appended (anchored: false in the result) and verifyChain keeps reporting the break.
 *
 * One writer at a time: the lock is taken with takeLock (created exclusively). If it names a live process (this one
 * included), open throws. If its holder is dead (a killed run, a pid of another user, or a lock written before this
 * boot), the lock is taken over atomically (see takeLock).
 *
 * @param {object} input
 * @param {string} input.dir  Chain directory, created if missing (e.g. `runs/audit/<nightId>`).
 * @param {string|Buffer} input.key  HMAC key (see auditKey); the CLIs read AUDIT_LOG_KEY.
 * @param {() => number} [input.now=Date.now]  Epoch ms, for recordedAt, the anchor's writtenAt and the lock.
 * @param {string} [input.principalId='still-broken-night']  Written into every authorization. Non-empty.
 * @param {number} [input.pid=process.pid]  Written into the lock.
 * @param {(pid: number) => boolean} [input.isProcessAlive]  As takeLock: default process.kill(pid, 0) succeeds.
 * @param {number} [input.bootTime]  As takeLock: epoch ms of this boot, default Date.now() - os.uptime() * 1000.
 * @returns {Promise<{ file: string, length: number,
 *   append: (entry: { line: string, issue: number|null, step: string }) => Promise<{ index: number, entryId: string,
 *     hash: string, fingerprint: string, recordedAt: string, anchored: boolean }>,
 *   close: () => Promise<void> }>}
 *   file = the ledger path; length = entries on disk when opened. append results are plain JSON; appends are
 *   serialised in call order. close() removes the lock (only once; later calls do nothing); append after close rejects.
 * @throws {TypeError} (rejects, creates nothing) for a bad dir, key (see auditKey), now, principalId, pid,
 *   isProcessAlive or bootTime.
 *   append rejects with TypeError when line is not a non-empty string, issue is neither null nor a positive integer,
 *   or step is not a non-empty string without whitespace (nothing is written).
 * @throws {Error} code 'EAUDITLOCKED' when another live writer holds the chain (or the lock file is unreadable);
 *   an Error when the ledger on disk is not valid JSON (open and append; nothing is written); fs errors pass through.
 * @example const chain = await openAuditChain({ dir: 'runs/audit/night-2026-12-19', key: process.env.AUDIT_LOG_KEY, now: () => 0 });
 *   await chain.append({ line: '1970-01-01T00:00:00Z  #929  run_repro  passed  $0.0000', issue: 929, step: 'run_repro' });
 *   // → { index: 0, entryId: 'audit-000000000000-<12 hex>', hash: '<64 hex>', fingerprint: '<sha256 of line>',
 *   //     recordedAt: '1970-01-01T00:00:00.000Z', anchored: true }
 *   await chain.close();
 * @example // after a restart the same dir continues: (await openAuditChain({ dir, key })).length → 1, next append has index 1
 * @example // while that chain is open, a second openAuditChain({ dir, key }) in any live process rejects with code 'EAUDITLOCKED'
 */
export async function openAuditChain(input) {
  const {
    dir, key, now = Date.now, principalId = 'still-broken-night', pid = process.pid,
    isProcessAlive = defaultIsProcessAlive, bootTime = defaultBootTime(),
  } = input ?? {};
  const paths = auditChainPaths(dir);
  const signingKey = auditKey(key);
  if (typeof now !== 'function') throw new TypeError('now must be a function');
  if (typeof principalId !== 'string' || principalId === '') throw new TypeError('principalId must be a non-empty string');
  if (!Number.isInteger(pid) || pid <= 0) throw new TypeError('pid must be a positive integer');
  if (typeof isProcessAlive !== 'function') throw new TypeError('isProcessAlive must be a function');
  if (typeof bootTime !== 'number' || !Number.isFinite(bootTime)) throw new TypeError('bootTime must be a finite number');

  await mkdir(dir, { recursive: true });
  const lock = await takeLock({ lock: paths.lock, pid, now, isProcessAlive, bootTime });
  let entries;
  try {
    entries = await readEntries(paths.file);
  } catch (error) {
    await lock.release();
    throw error;
  }

  let committed;
  let closed = false;
  let queue = Promise.resolve();
  let writes = 0;

  async function commitHeight(all, writtenAt) {
    const onDisk = await readAuditChainAnchor(paths.file, signingKey);
    if (onDisk.kind === 'invalid') return false;
    const disk = onDisk.kind === 'verified' ? onDisk.anchor : undefined;
    let standing = committed;
    if (!standing || (disk && disk.length > standing.length)) standing = disk;
    if (standing && !auditChainExtendsAnchor(all, standing)) return false;
    const head = all[all.length - 1];
    const anchor = makeAuditChainAnchor({ length: all.length, headHash: head.hash, headEntryId: head.entryId, writtenAt }, signingKey);
    writes += 1;
    await writeDurably(paths.anchor, `${JSON.stringify(anchor, null, 2)}\n`, `${pid}.${writes}`);
    committed = anchor;
    return true;
  }

  async function doAppend(line, issue, step) {
    const all = await readEntries(paths.file);
    const recordedAt = new Date(now()).toISOString();
    const fingerprint = sha256(line);
    const authorization = {
      protocol: OMEGA_OPERATION_AUTHORIZATION_PROTOCOL,
      authorizationId: `log-line-${all.length}`,
      fingerprint,
      at: recordedAt,
      principalId,
      action: step,
      resource: issue === null ? 'night' : 'issue',
      ...(issue === null ? {} : { resourceId: String(issue) }),
      decision: 'allow',
      reasons: ['runs log line'],
    };
    const previous = all.length > 0 ? all[all.length - 1] : null;
    const previousHash = typeof previous?.hash === 'string' ? previous.hash : null;
    const entry = makeEntry(authorization, all.length, { recordedAt }, previousHash, signingKey, true);
    all.push(entry);
    writes += 1;
    await writeDurably(paths.file, `${JSON.stringify({ version: 1, entries: all }, null, 2)}\n`, `${pid}.${writes}`);
    const anchored = await commitHeight(all, recordedAt);
    return { index: all.length - 1, entryId: entry.entryId, hash: entry.hash, fingerprint, recordedAt, anchored };
  }

  function append(entry) {
    const { line, issue, step } = entry ?? {};
    if (closed) return Promise.reject(new Error('audit chain is closed'));
    if (typeof line !== 'string' || line === '') return Promise.reject(new TypeError('line must be a non-empty string'));
    if (issue !== null && !(Number.isInteger(issue) && issue > 0)) {
      return Promise.reject(new TypeError('issue must be a positive integer or null'));
    }
    if (typeof step !== 'string' || !STEP.test(step)) {
      return Promise.reject(new TypeError('step must be a non-empty string without whitespace'));
    }
    const run = queue.then(() => doAppend(line, issue, step));
    queue = run.catch(() => undefined);
    return run;
  }

  async function close() {
    if (closed) return;
    closed = true;
    await queue;
    await lock.release();
  }

  return { file: paths.file, length: entries.length, append, close };
}
