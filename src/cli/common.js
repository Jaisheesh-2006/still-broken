import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Reads an issue number written in plain digits. Pure.
 * @param {unknown} text
 * @returns {number|null} the positive integer, or null for anything else ('0', '-1', '9.5', 'abc', '').
 */
export function parseIssueNumber(text) {
  if (typeof text !== 'string' || !/^\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/**
 * True when the module at `moduleUrl` is the script Node was started with.
 * @param {string} moduleUrl  import.meta.url of the caller.
 * @param {string|undefined} [argv1=process.argv[1]]
 * @returns {boolean}
 */
export function isEntryPoint(moduleUrl, argv1 = process.argv[1]) {
  return typeof argv1 === 'string' && path.resolve(argv1) === fileURLToPath(moduleUrl);
}

/**
 * Folders the CLIs use, all under the project root. ledgerDir is the ledger's root: each night's records are in their own
 * folder under it (ledger.js's nightLedgerDir).
 */
export function projectDirs(root) {
  return {
    ledgerDir: path.join(root, 'runs', 'ledger'),
    runsDir: path.join(root, 'runs'),
    cacheDir: path.join(root, '.cache'),
    proofsDir: path.join(root, 'proofs'),
  };
}
