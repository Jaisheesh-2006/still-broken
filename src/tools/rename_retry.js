import { rename as fsRename } from 'node:fs/promises';

/** The error codes a rename is retried on: Windows Defender or the search indexer briefly holding the target open. */
export const RETRY_CODES = Object.freeze(['EPERM', 'EACCES', 'EBUSY']);

/** The waits between tries, in ms: growing, about 3 seconds in total (3150 ms over 6 waits, so 7 tries). */
export const RETRY_DELAYS_MS = Object.freeze([50, 100, 200, 400, 800, 1600]);

const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Renames `from` to `to` (replacing `to`), retrying while Windows briefly refuses it. Every temp-file-then-rename write
 * in this project goes through it: the audit chain, the ledger, the issue cache and the step files.
 *
 * Tries rename(from, to). An error whose code is in RETRY_CODES ('EPERM', 'EACCES', 'EBUSY') is retried after
 * wait(delaysMs[i]), for each delay in order; once the delays run out, the last error is thrown as it is. Any other
 * error (ENOENT, EXDEV, ...) is thrown at once, without a wait.
 *
 * @param {string} from  Non-empty path.
 * @param {string} to    Non-empty path.
 * @param {object} [options]
 * @param {(from: string, to: string) => Promise<void>} [options.rename=fs/promises rename]
 * @param {(ms: number) => Promise<void>} [options.wait]  Default: a real timer. Tests pass one that resolves at once.
 * @param {number[]} [options.delaysMs=RETRY_DELAYS_MS]  Non-negative finite numbers; [] means a single try.
 * @returns {Promise<{ tries: number }>}  tries: how many renames were attempted (1 when the first one worked).
 * @throws {TypeError} (before any try) when from or to is not a non-empty string, rename or wait is not a function,
 *   or delaysMs is not an array of non-negative finite numbers.
 * @throws {Error} the rename's own error: at once for a code outside RETRY_CODES, else after the last try.
 * @example await renameWithRetry('a.json.1.tmp', 'a.json')  // → { tries: 1 }
 * @example // rename fails with EPERM twice, then works → { tries: 3 }; wait was called with 50, then 100
 * @example // rename always fails with EBUSY → throws that EBUSY error after 7 tries (6 waits, 3150 ms in total)
 */
export async function renameWithRetry(from, to, options = {}) {
  const { rename = fsRename, wait = defaultWait, delaysMs = RETRY_DELAYS_MS } = options ?? {};
  if (typeof from !== 'string' || from === '') throw new TypeError('from must be a non-empty string');
  if (typeof to !== 'string' || to === '') throw new TypeError('to must be a non-empty string');
  if (typeof rename !== 'function' || typeof wait !== 'function') throw new TypeError('rename and wait must be functions');
  if (!Array.isArray(delaysMs) || !delaysMs.every((ms) => typeof ms === 'number' && Number.isFinite(ms) && ms >= 0)) {
    throw new TypeError('delaysMs must be an array of non-negative finite numbers');
  }
  for (let tries = 1; ; tries += 1) {
    try {
      await rename(from, to);
      return { tries };
    } catch (error) {
      if (!RETRY_CODES.includes(error?.code) || tries > delaysMs.length) throw error;
      await wait(delaysMs[tries - 1]);
    }
  }
}
