/** Folder of the fork where agent-written regression tests live. */
export const FORK_TEST_DIR = 'test/nightshift';

const REQUIRE_CALL = /require\(\s*(['"])([^'"\n]+)\1\s*\)/g;
const PLUGIN = /^dayjs\/plugin\/([A-Za-z0-9_]+)$/;
const LOCALE = /^dayjs\/locale\/([a-z0-9-]+)$/;
const USES_MOCK_TIMERS = /\bmock\s*\.\s*timers\b/;

/** First line of every generated file; the rest of the file comes from the proof. */
export const FORK_TEST_HEADER = '// Written by Still Broken? from a reproducing test';

/** node:test on Jest's globals; with mock timers, node:test's frozen clock on mockdate (the fork's own dev dependency). */
function shim(mocksTimers) {
  return [
    ...(mocksTimers ? ["const MockDate = require('mockdate')", ''] : []),
    'const nodeTest = Object.assign((name, ...rest) => global.it(name, rest[rest.length - 1]), {',
    '  test: (name, ...rest) => global.it(name, rest[rest.length - 1]),',
    '  it: (name, ...rest) => global.it(name, rest[rest.length - 1]),',
    `  describe: (name, ...rest) => global.describe(name, rest[rest.length - 1])${mocksTimers ? ',' : ''}`,
    ...(mocksTimers ? [
      '  mock: {',
      '    timers: {',
      '      enable: ({ now = 0 } = {}) => MockDate.set(now),',
      '      reset: () => MockDate.reset()',
      '    }',
      '  }',
    ] : []),
    '})',
  ].join('\n');
}

/** True when the require call at source[start, end) is a statement of its own, so its value is not used. */
function isBareStatement(source, start, end) {
  const lines = source.slice(0, start).split('\n');
  if (lines.pop().trim() !== '' || !/^[ \t]*(?:;|\r?\n|\/\/|$)/.test(source.slice(end))) return false;
  const previous = lines.map((line) => line.trim()).reverse().find((line) => line !== '' && !/^(?:\/\/|\/\*|\*)/.test(line));
  return previous === undefined || !/(?:[=([,:?&|+]|=>)$/.test(previous);
}

/** An IANA zone name as it may be written into a single-quoted string: letters, digits, '_', '+', '-' and '/'. */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

function checkZone(tz) {
  if (typeof tz !== 'string' || !ZONE_NAME.test(tz)) throw new TypeError('tz must be an IANA zone name');
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    throw new TypeError('tz must be an IANA zone name');
  }
}

/**
 * The zone block: Jest 22 hands each test file a copy of `process` whose env does not reach V8, so the real process is
 * reached through Node's own require; assigning TZ on it switches the zone of every Date. afterAll assigns the saved
 * value back (deleting TZ does not reset V8's zone cache, so an unset TZ is first set to the zone that was in use, then
 * deleted), so the next file in the same worker runs in its own zone.
 */
function zoneBlock(tz) {
  return [
    `// Runs in ${tz}, the zone of the verdict. Jest gives tests a copy of process,`,
    '// so TZ is set on the real one and put back after this file.',
    "const zoneProcess = require('module').createRequire(__filename)('process')",
    'const savedZone = {}',
    '',
    'beforeAll(() => {',
    '  savedZone.tz = zoneProcess.env.TZ',
    '  savedZone.resolved = Intl.DateTimeFormat().resolvedOptions().timeZone',
    `  zoneProcess.env.TZ = '${tz}'`,
    '})',
    '',
    'afterAll(() => {',
    '  zoneProcess.env.TZ = savedZone.tz === undefined ? savedZone.resolved : savedZone.tz',
    '  if (savedZone.tz === undefined) delete zoneProcess.env.TZ',
    '})',
  ].join('\n');
}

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
 *   'dayjs/locale/<name>'            → require('../../src/locale/<name>').default, or without .default when the call is
 *                                      a statement of its own (`require('dayjs/locale/de');`: the fork's ESLint
 *                                      rejects an unused `.default`). <name>: lower-case letters, digits and '-'.
 *   'node:assert' or 'assert'        → require('assert')
 *   'node:assert/strict', 'assert/strict' → require('assert').strict
 *   'node:test' or 'test'            → nodeTest, a shim defined at the top: called as a function, or as .test, .it
 *                                      or .describe, it hands the name and the LAST argument (the test body; an
 *                                      options object in between is dropped) to Jest's global it / describe.
 *                                      When the proof writes `mock.timers`, the shim also has .mock.timers.enable({ now })
 *                                      and .reset(), on the fork's own mockdate (required first), so a clock frozen
 *                                      with `test.mock.timers.enable({ apis: ['Date'], now: new Date('...') })` is
 *                                      frozen in Jest too (now: a Date or milliseconds, default 0, as in node:test).
 * The result is: FORK_TEST_HEADER + ' #<issue>', the shim (only when node:test is required), the zone block (only for
 * a tz other than 'UTC'; after a blank line), a blank line, then the rewritten proof, ending with exactly one '\n'.
 * Quotes may be ' or "; a rewritten require keeps the quote it had. The text is not yet in the fork's style (the proof
 * keeps its semicolons): lintForkTest (fork_lint.js) formats it.
 * The zone block (code-written; the proof screen still forbids `process` in proofs) makes the file run in tz whatever
 * zone Jest was started in, and puts the zone back after the file:
 *   const zoneProcess = require('module').createRequire(__filename)('process')   (Jest 22's `process` is a copy whose
 *                                                                                env does not change the zone)
 *   beforeAll: saves zoneProcess.env.TZ and Intl's resolved zone, then sets zoneProcess.env.TZ = '<tz>'
 *   afterAll:  sets TZ back to the saved value; when it was unset, sets it to the saved resolved zone, then deletes it
 *              (a delete alone leaves V8 in tz)
 * @param {{ source: string, issue: number, tz?: string|null }} input  tz: the verdict zone (IANA); undefined, null or
 *   'UTC' adds no zone block (the fork's CI already runs in UTC), so the text is as before zones existed.
 * @returns {{ ok: true, text: string, path: string, bodyStartLine: number }
 *   | { ok: false, reason: 'require_not_allowed', module: string }}
 *   path: forkTestPath(issue). bodyStartLine: the 1-based line of text where the proof's first line is (2 + the lines
 *   of the shim and the zone block, plus their blank lines; 3 with neither). ok false for any other required module
 *   (the proof screen should have stopped it).
 * @throws {TypeError} when source is not a non-empty string, issue is not a positive integer, or tz is given and is not
 *   an IANA zone name Intl accepts, written only with letters, digits, '_', '+', '-' and '/' ('tz must be an IANA zone
 *   name').
 * @example toForkTest({ issue: 1272, tz: 'America/New_York', source: "const test = require('node:test');\ntest('x', () => {});\n" })
 *   // → { ok: true, path: 'test/nightshift/issue-1272.test.js', bodyStartLine: 24, text: '// Written by ... #1272\n'
 *   //     + <shim> + '\n\n// Runs in America/New_York, the zone of the verdict. ...\n...beforeAll(() => {\n...'
 *   //     + "  zoneProcess.env.TZ = 'America/New_York'\n})\n...\n\nconst test = nodeTest;\ntest('x', () => {});\n" }
 * @example toForkTest({ issue: 929, source: "const test = require('node:test');\nconst dayjs = require('dayjs');\ntest('x', () => {});\n" })
 *   // → { ok: true, path: 'test/nightshift/issue-929.test.js',
 *   //     text: "// Written by Still Broken? from a reproducing test #929\nconst nodeTest = ...\n\nconst test = nodeTest;\nconst dayjs = require('../../src').default;\ntest('x', () => {});\n" }
 * @example toForkTest({ issue: 961, source: "const dayjs = require('dayjs');\nrequire('dayjs/locale/de');\nconst fr = require('dayjs/locale/fr');\n" })
 *   // → text ends "const dayjs = require('../../src').default;\nrequire('../../src/locale/de');\nconst fr = require('../../src/locale/fr').default;\n"
 * @example toForkTest({ issue: 1, source: "require('fs')" })  // → { ok: false, reason: 'require_not_allowed', module: 'fs' }
 */
export function toForkTest(input) {
  const { source, issue, tz = null } = input ?? {};
  if (typeof source !== 'string' || source.trim() === '') throw new TypeError('source must be a non-empty string');
  const path = forkTestPath(issue);
  const zoned = tz !== null && tz !== 'UTC';
  if (zoned) checkZone(tz);
  let bad = null;
  let usesTest = false;
  const body = source.replace(REQUIRE_CALL, (call, quote, name, offset) => {
    if (name === 'dayjs') return `require(${quote}../../src${quote}).default`;
    const plugin = PLUGIN.exec(name);
    if (plugin) return `require(${quote}../../src/plugin/${plugin[1]}${quote}).default`;
    const locale = LOCALE.exec(name);
    if (locale) {
      const value = isBareStatement(source, offset, offset + call.length) ? '' : '.default';
      return `require(${quote}../../src/locale/${locale[1]}${quote})${value}`;
    }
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
  const head = [`${FORK_TEST_HEADER} #${issue}`, ...(usesTest ? [shim(USES_MOCK_TIMERS.test(source))] : []), ...(zoned ? ['', zoneBlock(tz)] : [])].join('\n');
  const bodyStartLine = head.split('\n').length + 2;
  return { ok: true, path, bodyStartLine, text: `${head}\n\n${body.trimEnd()}\n` };
}
