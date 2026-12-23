import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { SqliteMemoryStore, recordOperationalLesson } from '@future-agi/omega-core';
import { isNightId } from './log.js';

/** The Omega agent the lessons belong to, and their workspace. */
export const LESSON_AGENT = 'reproducer';
export const LESSON_WORKSPACE = 'still-broken';

const FAILURE_IMPORTANCE = 0.9;
const isPositiveInt = (v) => Number.isInteger(v) && v > 0;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The Omega memory file of the project's lessons. Pure.
 * @param {string} root  Absolute project root.
 * @returns {string} `<root>/runs/memory/lessons.sqlite`.
 * @throws {TypeError} when root is not an absolute path.
 */
export function lessonsFileFor(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('root must be an absolute path');
  return path.join(root, 'runs', 'memory', 'lessons.sqlite');
}

const openSqlite = (file) => SqliteMemoryStore.open(file);

function checkFile(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new TypeError('file must be an absolute path');
}

/** The lesson in one Omega memory record, or null when the record is not one of ours. */
function lessonOf(memory) {
  const m = memory?.metadata;
  if (!isPlainObject(m) || !isPositiveInt(m.issue) || !isNightId(m.nightId) || typeof m.reason !== 'string') return null;
  return {
    issue: m.issue, nightId: m.nightId, reason: m.reason,
    attempts: Array.isArray(m.attempts) ? m.attempts.filter((a) => typeof a === 'string') : [],
    proofFile: typeof m.proofFile === 'string' ? m.proofFile : null,
    expiresAt: typeof m.expiresAt === 'string' ? m.expiresAt : null, createdAt: String(memory.createdAt ?? ''),
  };
}

async function liveLessons(store, now) {
  const memories = await store.list();
  return memories.map(lessonOf).filter((l) => l !== null && (l.expiresAt === null || Date.parse(l.expiresAt) > now()));
}

/**
 * Sorts the newest lesson first: by expiresAt, which comes from the caller's clock, and by createdAt (Omega's own clock, where
 * two saves can share a millisecond) only when an expiresAt is missing or both are equal.
 */
function newestFirst(a, b) {
  const byExpiry = a.expiresAt === null || b.expiresAt === null ? 0 : Date.parse(b.expiresAt) - Date.parse(a.expiresAt);
  return byExpiry || (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
}

/** Why each of the night's attempts failed, in order (the judge's reason codes). */
function attemptReasons(record) {
  const runs = Array.isArray(record.runs) ? record.runs : [];
  return runs.filter((r) => r?.kind === 'attempt' && typeof r.reason === 'string' && r.reason !== '').map((r) => r.reason);
}

/**
 * Saves one Omega operational lesson (recordOperationalLesson, agent LESSON_AGENT, workspace LESSON_WORKSPACE, tags
 * 'issue-<n>' and '<nightId>') per issue a night could not reproduce, so a later night rechecks it with a different
 * approach. A lesson lives 14 days (Omega's default).
 *
 * Only records with verdict 'could_not_reproduce' count. Issues in `exclude` get no lesson: the caller passes the dev and
 * holdout issues, because a lesson from their results would tune the scored issues.
 * Safe to rerun: a live lesson of the same issue and night is not written again.
 *
 * @param {object} input
 * @param {string} input.file  Absolute path, as lessonsFileFor (its folder is created).
 * @param {string} input.nightId  The night the records belong to.
 * @param {object[]} input.records  That night's ledger records. Read: issue, verdict, reason, runs (entries of kind
 *   'attempt': their reason), proofFile.
 * @param {number[]} input.exclude  Issue numbers that never get a lesson (required; [] for none).
 * @param {() => number} [input.now=Date.now]
 * @param {(file: string) => Promise<object>} [input.openStore]  Opens an Omega memory store; default SqliteMemoryStore.open.
 * @returns {Promise<{ saved: number[], already: number[] }>}  Issue numbers, ascending. Issues left out by `exclude` are not
 *   reported, so no holdout result shows. The store is always closed.
 * @throws {TypeError} file not absolute; an invalid nightId ('invalid nightId: <value>'); records not an array; exclude
 *   not an array of positive integers. Store errors pass through.
 * @example await saveLessons({ file, nightId: 'night-2026-12-20', records: [{ issue: 961, verdict: 'could_not_reproduce', reason: 'passes_on_both', runs: [], proofFile: null }, { issue: 596, verdict: 'still_broken' }], exclude: [933] })
 *   // → { saved: [961], already: [] }
 */
export async function saveLessons(input) {
  const { file, nightId, records, exclude, now = Date.now, openStore = openSqlite } = input ?? {};
  checkFile(file);
  if (!isNightId(nightId)) throw new TypeError(`invalid nightId: ${nightId}`);
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  if (!Array.isArray(exclude) || !exclude.every(isPositiveInt)) throw new TypeError('exclude must be an array of positive integers');
  const failed = records.filter((r) => isPositiveInt(r?.issue) && r.verdict === 'could_not_reproduce').sort((a, b) => a.issue - b.issue);
  const left = new Set(exclude);
  const out = { saved: [], already: [] };
  await mkdir(path.dirname(file), { recursive: true });
  const store = await openStore(file);
  try {
    const have = new Set((await liveLessons(store, now)).filter((l) => l.nightId === nightId).map((l) => l.issue));
    for (const record of failed.filter((r) => !left.has(r.issue))) {
      if (have.has(record.issue)) {
        out.already.push(record.issue);
        continue;
      }
      const reason = String(record.reason ?? '');
      await recordOperationalLesson(store, {
        content: `AVOID: repeating the ${nightId} approach to dayjs issue ${record.issue}; it ended with ${reason || 'no reason recorded'}`,
        tags: [`issue-${record.issue}`, nightId], importance: FAILURE_IMPORTANCE, agentId: LESSON_AGENT,
        workspaceId: LESSON_WORKSPACE, now,
        // Omega redacts content that looks personal (dates can), so the exact facts live in metadata.
        metadata: {
          issue: record.issue, nightId, reason, attempts: attemptReasons(record),
          proofFile: typeof record.proofFile === 'string' ? record.proofFile : null,
        },
      });
      out.saved.push(record.issue);
    }
  } finally {
    await store.close?.();
  }
  return out;
}

/**
 * The newest live lesson about one issue: the one with the latest expiresAt (its save time by saveLessons' `now`, plus 14 days).
 * createdAt, which Omega sets from the real clock, decides only between two lessons when an expiresAt is missing or both are equal.
 * @param {object} input
 * @param {string} input.file  Absolute path, as lessonsFileFor. A missing file means no lesson, and is not created.
 * @param {number} input.issue
 * @param {string|null} [input.notFrom=null]  A night whose own lessons are ignored (a night never rechecks itself).
 * @param {() => number} [input.now=Date.now]
 * @param {(file: string) => Promise<object>} [input.openStore]  As saveLessons.
 * @param {(file: string) => boolean} [input.exists=fs.existsSync]
 * @returns {Promise<{ nightId: string, reason: string, attempts: string[], proofFile: string|null }|null>}  Plain JSON.
 *   attempts: the reason of each earlier attempt, in order; proofFile: relative to the root, as in the ledger. null when
 *   there is no live lesson (none saved, or all past their expiresAt). The store is always closed.
 * @throws {TypeError} file not absolute; issue not a positive integer. Store errors pass through.
 * @example await recallLesson({ file, issue: 961 })
 *   // → { nightId: 'night-2026-12-20', reason: 'passes_on_both', attempts: ['weak_test:fork_lint', 'passes_on_both'], proofFile: 'runs/proofs/night-2026-12-20/961.test.cjs' }
 * @example await recallLesson({ file, issue: 929 })  // → null
 */
export async function recallLesson(input) {
  const { file, issue, notFrom = null, now = Date.now, openStore = openSqlite, exists = existsSync } = input ?? {};
  checkFile(file);
  if (!isPositiveInt(issue)) throw new TypeError(`issue must be a positive integer, got ${issue}`);
  if (!exists(file)) return null;
  const store = await openStore(file);
  try {
    const found = (await liveLessons(store, now)).filter((l) => l.issue === issue && l.nightId !== notFrom)
      .sort(newestFirst)[0];
    return found ? { nightId: found.nightId, reason: found.reason, attempts: found.attempts, proofFile: found.proofFile } : null;
  } finally {
    await store.close?.();
  }
}
