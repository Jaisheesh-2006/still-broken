/** Folder of the fork where agent-written regression tests live. */
export const FORK_TEST_DIR = 'test/nightshift';

const REQUIRE_CALL = /require\(\s*(['"])([^'"\n]+)\1\s*\)/g;
const PLUGIN = /^dayjs\/plugin\/([A-Za-z0-9_]+)$/;

/** First line of every generated file; the rest of the file comes from the proof. */
export const FORK_TEST_HEADER = '// Written by Still Broken? from a reproducing test';

const SHIM = [
  "const nodeTest = Object.assign((name, ...rest) => global.it(name, rest[rest.length - 1]), {",
  '  test: (name, ...rest) => global.it(name, rest[rest.length - 1]),',
  '  it: (name, ...rest) => global.it(name, rest[rest.length - 1]),',
  '  describe: (name, ...rest) => global.describe(name, rest[rest.length - 1])',
  '})',
].join('\n');

/**
 * The fork path of the regression test for one issue. Pure.
 * @param {number} issue  Positive integer.
 * @returns {string} `test/nightshift/issue-<issue>.test.js` ('/'-separated).
 * @throws {TypeError} when issue is not a positive integer.
 * @example forkTestPath(929)  // → 'test/nightshift/issue-929.test.js'
 */
export function forkTestPath(issue) {
  if (!Number.isInteger(issue) || issue <= 0) throw new TypeError('issue must be a positive integer');
  return `${FORK_TEST_DIR}/issue-${issue}.test.js`;
}

/**
 * Turns a proof (a CommonJS node:test file that passed checkProofSource) into a test the fork's Jest 22 runs against
 * the fork's own source, so CI and SonarQube judge it. Pure. Only `require('<module>')` calls change; every other
 * character of the proof stays as written:
 *   'dayjs'                          → require('../../src').default
 *   'dayjs/plugin/<name>'            → require('../../src/plugin/<name>').default
 *   'node:assert' or 'assert'        → require('assert')
 *   'node:assert/strict', 'assert/strict' → require('assert').strict
 *   'node:test' or 'test'            → nodeTest, a shim defined at the top: called as a function, or as .test, .it
 *                                      or .describe, it hands the name and the LAST argument (the test body; an
 *                                      options object in between is dropped) to Jest's global it / describe.
 * The result is: FORK_TEST_HEADER + ' #<issue>', the shim (only when node:test is required), a blank line, then the
 * rewritten proof, ending with exactly one '\n'. Quotes may be ' or "; a rewritten require keeps the quote it had.
 * @param {{ source: string, issue: number }} input
 * @returns {{ ok: true, text: string, path: string } | { ok: false, reason: 'require_not_allowed', module: string }}
 *   path: forkTestPath(issue). ok false for any other required module (the proof screen should have stopped it).
 * @throws {TypeError} when source is not a non-empty string, or issue is not a positive integer.
 * @example toForkTest({ issue: 929, source: "const test = require('node:test');\nconst dayjs = require('dayjs');\ntest('x', () => {});\n" })
 *   // → { ok: true, path: 'test/nightshift/issue-929.test.js',
 *   //     text: "// Written by Still Broken? from a reproducing test #929\nconst nodeTest = ...\n\nconst test = nodeTest;\nconst dayjs = require('../../src').default;\ntest('x', () => {});\n" }
 * @example toForkTest({ issue: 1, source: "require('fs')" })  // → { ok: false, reason: 'require_not_allowed', module: 'fs' }
 */
export function toForkTest(input) {
  const { source, issue } = input ?? {};
  if (typeof source !== 'string' || source.trim() === '') throw new TypeError('source must be a non-empty string');
  const path = forkTestPath(issue);
  let bad = null;
  let usesTest = false;
  const body = source.replace(REQUIRE_CALL, (call, quote, name) => {
    if (name === 'dayjs') return `require(${quote}../../src${quote}).default`;
    const plugin = PLUGIN.exec(name);
    if (plugin) return `require(${quote}../../src/plugin/${plugin[1]}${quote}).default`;
    if (name === 'node:assert' || name === 'assert') return `require(${quote}assert${quote})`;
    if (name === 'node:assert/strict' || name === 'assert/strict') return `require(${quote}assert${quote}).strict`;
    if (name === 'node:test' || name === 'test') {
      usesTest = true;
      return 'nodeTest';
    }
    bad ??= name;
    return call;
  });
  if (bad !== null) return { ok: false, reason: 'require_not_allowed', module: bad };
  const head = [`${FORK_TEST_HEADER} #${issue}`, ...(usesTest ? [SHIM] : [])].join('\n');
  return { ok: true, path, text: `${head}\n\n${body.replace(/\s+$/, '')}\n` };
}
