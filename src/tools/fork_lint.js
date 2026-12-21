import { execFile } from 'node:child_process';
import path from 'node:path';
import { minimalEnv } from './worktree.js';

/** Where the fork's own ESLint lives, relative to the fork clone (eslint 4's command-line entry). */
export const FORK_ESLINT_BIN = ['node_modules', 'eslint', 'bin', 'eslint.js'];

const DEFAULT_TIMEOUT_MS = 120_000;

/**
 * Starts `file` with an argument array (never a shell), writes options.input to its stdin, and resolves for every
 * exit, like worktree.js's defaultRun: { code: 0 | <exit code> | null (killed or timed out), stdout, stderr }.
 * Rejects only when the process could not be started.
 */
function runWithInput(file, args, options) {
  const { input = '', ...rest } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { ...rest, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const out = String(stdout ?? '');
      const err = String(stderr ?? '');
      if (!error) return resolve({ code: 0, stdout: out, stderr: err });
      if (typeof error.code === 'number') return resolve({ code: error.code, stdout: out, stderr: err });
      if (error.killed || error.signal) return resolve({ code: null, stdout: out, stderr: err || String(error.signal ?? 'killed') });
      return reject(error);
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input, 'utf8');
  });
}

function firstLine(text) {
  return String(text ?? '').trim().split(/\r?\n/, 1)[0] ?? '';
}

function isRelativeForkPath(p) {
  return typeof p === 'string' && p !== '' && !path.isAbsolute(p) && !p.includes('\\')
    && p.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * Formats a converted fork test with the fork's own ESLint and config, and reports what is left. Never writes a file
 * and changes nothing in the fork: ESLint reads the text on stdin and returns the fixed text (`--fix-dry-run`).
 *
 * Runs run(nodeExe, [<forkDir>/node_modules/eslint/bin/eslint.js, '--stdin', '--stdin-filename', <path>,
 * '--fix-dry-run', '--format', 'json'], { cwd: forkDir, input: text, env: minimalEnv(process.env), windowsHide: true,
 * timeout: timeoutMs }). cwd and the stdin file name make ESLint use the fork's .eslintrc.json and resolve
 * `require('../../src')` as the fork's CI does (`npm run lint` lints test/*).
 *
 * @param {object} input
 * @param {string} input.text     The converted test (toForkTest's text). Non-empty.
 * @param {string} input.path     Its fork path, '/'-separated and relative, e.g. 'test/nightshift/issue-929.test.js'
 *   (no '.', '..' or empty part, no '\\').
 * @param {string} input.forkDir  Absolute path of the fork clone (config.forkDir), with node_modules installed.
 * @param {string} [input.nodeExe=process.execPath]  Absolute path of node.
 * @param {(file: string, args: string[], options: object) => Promise<{ code: number|null, stdout: string, stderr: string }>}
 *   [input.run]  Process runner; options.input is written to the child's stdin. Default: execFile with an argument array.
 * @param {number} [input.timeoutMs=120000]  Positive integer.
 * @returns {Promise<{ ok: boolean, text: string, fixed: boolean,
 *   errors: Array<{ rule: string, line: number|null, column: number|null, message: string }> }>}  Plain JSON.
 *   text: ESLint's fixed text when it fixed something (its `output`), else the input text unchanged; fixed: whether it
 *   did. errors: every message of severity 2 that is left after the fixes, in ESLint's order; rule is its ruleId, or
 *   'parse_error' for a fatal message without one. Warnings (severity 1) are dropped: the fork's lint passes with
 *   them. ok = errors is empty.
 * @throws {TypeError} text not a non-empty string; path not as above; forkDir or nodeExe not absolute; run not a
 *   function; timeoutMs not a positive integer.
 * @throws {Error} ESLint did not run: run rejects (passed through); exit code other than 0 or 1 ('eslint_failed:<code>:
 *   <first stderr line>'); stdout is not a JSON array whose first element has a `messages` array ('eslint_output_invalid:
 *   <first stderr line>'). A missing fork install ends here, never as a lint error.
 * @example await lintForkTest({ text: "const a = 1;\nit('x', () => { expect(a).toBe(1); });\n", path: 'test/nightshift/issue-1.test.js', forkDir })
 *   // → { ok: true, fixed: true, errors: [], text: "const a = 1\nit('x', () => { expect(a).toBe(1) })\n" }
 * @example await lintForkTest({ text: "let unused = 1\n", path: 'test/nightshift/issue-2.test.js', forkDir })
 *   // → { ok: false, fixed: true, text: 'const unused = 1\n',
 *   //     errors: [{ rule: 'no-unused-vars', line: 1, column: 7, message: "'unused' is assigned a value but never used." }] }
 */
export async function lintForkTest(input) {
  const { text, path: file, forkDir, nodeExe = process.execPath, run = runWithInput, timeoutMs = DEFAULT_TIMEOUT_MS } = input ?? {};
  if (typeof text !== 'string' || text.trim() === '') throw new TypeError('text must be a non-empty string');
  if (!isRelativeForkPath(file)) throw new TypeError('path must be a relative /-separated fork path');
  if (typeof forkDir !== 'string' || !path.isAbsolute(forkDir)) throw new TypeError('forkDir must be an absolute path');
  if (typeof nodeExe !== 'string' || !path.isAbsolute(nodeExe)) throw new TypeError('nodeExe must be an absolute path');
  if (typeof run !== 'function') throw new TypeError('run must be a function');
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs must be a positive integer');

  const args = [
    path.join(forkDir, ...FORK_ESLINT_BIN), '--stdin', '--stdin-filename', file, '--fix-dry-run', '--format', 'json',
  ];
  const result = await run(nodeExe, args, {
    cwd: forkDir, input: text, env: minimalEnv(process.env), windowsHide: true, timeout: timeoutMs,
  });
  if (result?.code !== 0 && result?.code !== 1) throw new Error(`eslint_failed:${result?.code}:${firstLine(result?.stderr)}`);
  let report;
  try {
    report = JSON.parse(String(result.stdout ?? ''));
  } catch {
    report = null;
  }
  const first = Array.isArray(report) ? report[0] : null;
  if (first === null || typeof first !== 'object' || !Array.isArray(first?.messages)) {
    throw new Error(`eslint_output_invalid:${firstLine(result.stderr)}`);
  }
  const fixed = typeof first.output === 'string';
  const errors = first.messages
    .filter((m) => m !== null && typeof m === 'object' && m.severity === 2)
    .map((m) => ({
      rule: typeof m.ruleId === 'string' && m.ruleId !== '' ? m.ruleId : 'parse_error',
      line: Number.isInteger(m.line) ? m.line : null,
      column: Number.isInteger(m.column) ? m.column : null,
      message: String(m.message ?? '').replace(/\s+/g, ' ').trim(),
    }));
  return { ok: errors.length === 0, text: fixed ? first.output : text, fixed, errors };
}
