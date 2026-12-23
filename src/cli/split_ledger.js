import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MANUAL_LEDGER, nightLedgerDir } from '../tools/ledger.js';
import { isNightId } from '../tools/log.js';
import { renameWithRetry } from '../tools/rename_retry.js';
import { isEntryPoint, projectDirs } from './common.js';

const execFileAsync = promisify(execFile);

/** The commit that still holds night 1's 15 dev records, which later dev trials overwrote, and that night. */
export const RESTORE_FROM = Object.freeze({ commit: '4e7143b', nightId: 'night-2026-12-20' });

const FLAT_RECORD = /^([1-9]\d*)\.json$/;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Runs git and returns its stdout as bytes, so a record is never decoded or re-encoded. */
async function gitBytes(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

async function readOrNull(file) {
  try {
    return await readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/** The folder a record belongs in: its own nightId, or 'manual' for a hand-made record without one. */
function folderOf(bytes, name) {
  let record;
  try {
    record = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`${name} is not valid JSON: ${error.message}`, { cause: error });
  }
  const nightId = record?.nightId ?? MANUAL_LEDGER;
  if (!isNightId(nightId)) throw new Error(`${name} has an invalid nightId: ${nightId}`);
  return nightId;
}

async function flatRecords(ledgerRoot) {
  let names;
  try {
    names = await readdir(ledgerRoot);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const sources = [];
  for (const name of names.filter((n) => FLAT_RECORD.test(n))) {
    const file = path.join(ledgerRoot, name);
    const bytes = await readFile(file);
    sources.push({ name, bytes, folder: folderOf(bytes, name), flat: file });
  }
  return sources;
}

async function committedRecords({ root, commit, nightId, git }) {
  const listed = await git(root, ['ls-tree', '--name-only', commit, 'runs/ledger/']);
  const sources = [];
  for (const line of listed.toString('utf8').split(/\r?\n/)) {
    const name = path.posix.basename(line.trim());
    if (!FLAT_RECORD.test(name)) continue;
    const bytes = await git(root, ['cat-file', 'blob', `${commit}:runs/ledger/${name}`]);
    if (folderOf(bytes, `${commit}:${name}`) === nightId) sources.push({ name, bytes, folder: nightId, flat: null });
  }
  return sources;
}

/** Records in every folder of the ledger on disk, by folder name. */
async function recordsPerFolder(ledgerRoot) {
  const nights = {};
  let entries = [];
  try {
    entries = await readdir(ledgerRoot, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  for (const folder of entries.filter((e) => e.isDirectory() && isNightId(e.name)).map((e) => e.name).sort()) {
    const names = await readdir(nightLedgerDir(ledgerRoot, folder));
    nights[folder] = names.filter((n) => FLAT_RECORD.test(n)).length;
  }
  return nights;
}

/** Writes bytes to a new file through a temp file and a rename, then reads them back. */
async function copyChecked(target, bytes) {
  await mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  try {
    await writeFile(temp, bytes);
    await renameWithRetry(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
  if (sha256(await readFile(target)) !== sha256(bytes)) throw new Error(`the copy ${target} differs from its source`);
}

/**
 * One-off move from one ledger folder for every night (`runs/ledger/<issue>.json`) to one folder per night
 * (`runs/ledger/<nightId>/<issue>.json`). The records are submission evidence, so every copy is byte for byte: the bytes
 * are never parsed and rewritten, only read to find the nightId.
 *
 * Sources: (a) every flat `<ledger root>/<digits>.json`; its folder is the record's nightId, or 'manual' when it has none;
 * (b) the flat records committed at `commit` whose nightId is `nightId` (`git ls-tree` and `git cat-file blob`, read-only),
 * which restores records a later run overwrote. Other files are left alone.
 *
 * Order: 1. every source is read and its target checked first. A target that already exists with other bytes is a
 * conflict, and so are two sources with different bytes for one target: any conflict → nothing is written or removed.
 * 2. Each missing target is written through a temp file and read back (SHA-256 compared with the source).
 * 3. Only then is each flat file removed, after its target was read back and matches.
 * Safe to rerun: a second run finds every target in place and copies nothing; a run after a crash finishes the rest.
 *
 * @param {object} [input]
 * @param {string} [input.root=process.cwd()]
 * @param {string} [input.commit=RESTORE_FROM.commit]  @param {string} [input.nightId=RESTORE_FROM.nightId]
 * @param {(cwd: string, args: string[]) => Promise<Buffer>} [input.git]  Runs git with an argument array; default the real git.
 * @param {(line: string) => void} [input.print=console.log]
 * @returns {Promise<{ exitCode: 0|1, copied: number, restored: number, already: number, removed: number,
 *   conflicts: string[], nights: Record<string, number> }>}
 *   copied: targets written from flat files; restored: targets written from the commit; already: distinct targets of this run's
 *   sources that were in place with the same bytes; removed: flat files removed; conflicts: '/'-separated paths
 *   ('<nightId>/<issue>.json'), distinct, in the order found; nights: records per folder on disk after the run, every folder of the ledger ({} on a
 *   conflict). exitCode 1 only for conflicts. Prints 'conflict: <path> already holds a different record' per conflict and
 *   'nothing was changed', or 'split_ledger: <copied> copied, <restored> restored from <commit>, <already> already in
 *   place, <removed> flat files removed' and one '<nightId>: <n> records' line per folder.
 * @throws {Error} a source that is not JSON or whose nightId is not a night id (nothing is written); git's errors; a copy
 *   that does not match its source (its flat file is kept).
 * @example await splitLedger({ root })  // 145 flat records, 15 of them a trial's, and night 1's 145 in the commit
 *   // → { exitCode: 0, copied: 145, restored: 15, already: 0, removed: 145, conflicts: [], nights: { 'night-2026-12-20': 145, 'trial-2026-12-21i': 15 } }
 * @example await splitLedger({ root })  // again → { exitCode: 0, copied: 0, restored: 0, already: 145, removed: 0, ... }
 */
export async function splitLedger(input = {}) {
  const {
    root = process.cwd(), commit = RESTORE_FROM.commit, nightId = RESTORE_FROM.nightId, git = gitBytes, print = console.log,
  } = input;
  const { ledgerDir: ledgerRoot } = projectDirs(path.resolve(root));
  const sources = [...await flatRecords(ledgerRoot), ...await committedRecords({ root: path.resolve(root), commit, nightId, git })];

  const targets = new Map();
  const conflicts = new Set();
  for (const source of sources) {
    const target = path.join(nightLedgerDir(ledgerRoot, source.folder), source.name);
    const held = targets.get(target);
    const standing = held ? held.bytes : await readOrNull(target);
    if (standing !== null && !standing.equals(source.bytes)) conflicts.add(`${source.folder}/${source.name}`);
    if (!held) targets.set(target, { bytes: source.bytes, exists: standing !== null, fromCommit: source.flat === null });
  }
  if (conflicts.size > 0) {
    for (const name of conflicts) print(`conflict: ${name} already holds a different record`);
    print('nothing was changed');
    return { exitCode: 1, copied: 0, restored: 0, already: 0, removed: 0, conflicts: [...conflicts], nights: {} };
  }

  const counts = { copied: 0, restored: 0, already: 0, removed: 0 };
  for (const [target, { bytes, exists, fromCommit }] of targets) {
    if (exists) {
      counts.already += 1;
      continue;
    }
    await copyChecked(target, bytes);
    counts[fromCommit ? 'restored' : 'copied'] += 1;
  }
  for (const source of sources.filter((s) => s.flat !== null)) {
    const copy = await readFile(path.join(nightLedgerDir(ledgerRoot, source.folder), source.name));
    if (!copy.equals(source.bytes)) throw new Error(`the copy of ${source.name} differs from its source`);
    await rm(source.flat);
    counts.removed += 1;
  }

  const nights = await recordsPerFolder(ledgerRoot);
  print(`split_ledger: ${counts.copied} copied, ${counts.restored} restored from ${commit}, ${counts.already} already in place, `
    + `${counts.removed} flat files removed`);
  for (const [folder, n] of Object.entries(nights)) print(`${folder}: ${n} records`);
  return { exitCode: 0, ...counts, conflicts: [], nights };
}

if (isEntryPoint(import.meta.url)) {
  process.exitCode = (await splitLedger()).exitCode;
}
