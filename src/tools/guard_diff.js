/** The roles whose edits are guarded, and what each may touch. */
export const GUARD_ROLES = Object.freeze(['reproducer', 'fixer']);

/** Config whose change could make a check pass without fixing anything. Matched against '/'-separated paths. */
const CONFIG_FILES = [
  /^\.github\//, /(^|\/)sonar-project\.properties$/, /(^|\/)\.sonarcloud\.properties$/, /(^|\/)package(-lock)?\.json$/,
  /(^|\/)npm-shrinkwrap\.json$/,
  /(^|\/)\.eslintrc(\.\w+)?$/, /(^|\/)\.eslintignore$/, /(^|\/)eslint\.config\.\w+$/, /(^|\/)babel\.config\.\w+$/,
  /(^|\/)\.babelrc(\.\w+)?$/, /(^|\/)jest\.config\.\w+$/, /(^|\/)karma[\w.-]*\.js$/, /(^|\/)tsconfig[\w.-]*\.json$/,
  /(^|\/)\.npmrc$/, /(^|\/)\.gitattributes$/, /(^|\/)\.gitignore$/, /^build\//,
];
const SUPPRESSIONS = [
  /NOSONAR|eslint-disable|prettier-ignore|jscs:disable/i, /@ts-(?:ignore|nocheck|expect-error)/i,
  /(?:istanbul|c8|v8|jshint)\s+ignore/i, /node:coverage\s+(?:ignore|disable)/i,
];
const SKIPS = [
  /\b(?:it|test|describe)(?:\.(?:concurrent|failing|each))?\.(?:skip|only|todo)\s*[(.`]/,
  /(?<![.\w$])[xf](?:it|test|describe)\s*[(.`]/, /\b(?:skip|todo|only)\s*:\s*true\b/,
];
const ANY_TS = [/[:<,|&]\s*any\b/, /\bas\s+any\b/, /=>?\s*any\b/, /\bany\s*\[\]/];
const ANY_JSDOC = /\{\s*any\s*\}|\{\s*\*\s*\}/;
/** The type of a JSDoc tag: '@param {<type>}'. */
const JSDOC_TYPE = /@\w+\s+\{([^}]*)\}/g;
/** `any` or `*` standing as a whole type inside a larger one: Array<any>, Record<string, any>, any[], ?*, string|*. */
const ANY_IN_TYPE = /(?:^|[<,|(?!.\s])(?:any|\*)(?=$|[>,|)[\]\s=])/;

const posix = (p) => String(p).replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * Reads `git diff` output (unified format, as `git diff --no-color` or `git diff --no-color HEAD` prints it) into the
 * changes guardDiff checks. Pure.
 * @param {string} text
 * @returns {Array<{ path: string, kind: 'add'|'modify'|'delete', added: Array<{ line: number, text: string }>, from?: string }>}
 *   One entry per file, in diff order. path: the new path ('b/...' without 'b/'; the old one for a deleted file).
 *   kind: 'add' for 'new file mode', 'delete' for 'deleted file mode', else 'modify'. added: each '+' line of the
 *   hunks (not the '+++' header), without its '+', with its line number in the new file (from the '@@ -a,b +c,d @@'
 *   header; context lines count, '-' lines don't). A rename counts as a 'modify' of the new path,
 *   with from: the old path ('rename from ...'); from is left out for every other file.
 * @throws {TypeError} when text is not a string.
 * @example parseUnifiedDiff('diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,2 @@\n x\n-y\n+z\n')
 *   // → [{ path: 'src/a.js', kind: 'modify', added: [{ line: 2, text: 'z' }] }]
 */
export function parseUnifiedDiff(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const files = [];
  let file = null;
  let nextLine = 0;
  let inHunk = false;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) {
      const match = / b\/(.+)$/.exec(raw);
      file = { path: match ? match[1] : raw.slice(11), kind: 'modify', added: [] };
      files.push(file);
      inHunk = false;
    } else if (file && !inHunk && raw.startsWith('new file mode')) {
      file.kind = 'add';
    } else if (file && !inHunk && raw.startsWith('rename from ')) {
      file.from = raw.slice('rename from '.length);
    } else if (file && !inHunk && raw.startsWith('deleted file mode')) {
      file.kind = 'delete';
    } else if (file && !inHunk && raw.startsWith('--- a/') && file.kind === 'delete') {
      file.path = raw.slice(6);
    } else if (file && !inHunk && raw.startsWith('+++ b/')) {
      file.path = raw.slice(6);
    } else if (file && raw.startsWith('@@')) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      nextLine = match ? Number(match[1]) : 0;
      inHunk = Boolean(match);
    } else if (file && inHunk) {
      if (raw.startsWith('+')) {
        file.added.push({ line: nextLine, text: raw.slice(1) });
        nextLine += 1;
      } else if (raw.startsWith(' ')) {
        nextLine += 1;
      }
    }
  }
  return files;
}

function isAllowedPath(role, path, allowed) {
  if (allowed.includes(path)) return true;
  return role === 'fixer' && path.startsWith('src/') && !path.split('/').includes('..');
}

function hasAnyType(path, text) {
  if (/\.(?:ts|tsx|mts|cts)$/.test(path)) return ANY_TS.some((re) => re.test(text));
  return ANY_JSDOC.test(text) || [...text.matchAll(JSDOC_TYPE)].some((m) => ANY_IN_TYPE.test(m[1]));
}

function lineRules(path, text) {
  const rules = [];
  if (SUPPRESSIONS.some((re) => re.test(text))) rules.push('suppression');
  if (SKIPS.some((re) => re.test(text))) rules.push('skipped_test');
  if (hasAnyType(path, text)) rules.push('any_type');
  return rules;
}

/** The rule a path itself breaks, whatever happens to the file, or null. */
function pathRule(role, path, allow) {
  if (CONFIG_FILES.some((re) => re.test(path))) return 'config_file';
  if (path.startsWith('test/') && !allow.includes(path)) return 'other_test';
  return isAllowedPath(role, path, allow) ? null : 'path_not_allowed';
}

/**
 * Checks an agent's changes before they become a PR (and, through hook_guard, before each edit happens). Pure.
 *
 * Per changed file (path '\\' → '/', a leading './' dropped), first matching rule wins for the file itself:
 *   'deleted_file'      kind 'delete' (no agent deletes a file).
 *   'config_file'       CI, SonarQube, lint, Babel, Jest, Karma, TypeScript, npm or git config, package.json and the
 *                       lock file in any folder, or anything under build/ (.github/**, sonar-project.properties, .eslintrc*, ...).
 *   'other_test'        a path under test/ that is not in `allowed`.
 *   'path_not_allowed'  any other path not allowed: the Reproducer may touch only `allowed`; the Fixer also any path
 *                       under src/.
 * A renamed file (change.from set and different from path) also gets one violation for its old path, before the new
 * path's: the old path's 'config_file', 'other_test' or 'path_not_allowed', else 'deleted_file' (a rename removes it).
 * And per added line of a file (each line once per rule):
 *   'suppression'   NOSONAR, eslint-disable, @ts-ignore, @ts-nocheck, @ts-expect-error, istanbul ignore, c8 ignore,
 *                   v8 ignore, jshint ignore, node:coverage ignore, node:coverage disable, prettier-ignore,
 *                   jscs:disable (any case).
 *   'skipped_test'  it/test/describe .skip .only .todo, called directly or chained (`test.skip(`, `it.skip.each(`,
 *                   `test.concurrent.only(`); xit xtest xdescribe fit ftest fdescribe the same way (not as a method:
 *                   `box.fit(` is fine); `skip: true`, `todo: true`, `only: true`.
 *   'any_type'      in .ts/.tsx/.mts/.cts files `any` as a type: `: any`, `as any`, `<any>`, `Record<string, any>`,
 *                   `any[]`, `string | any`, `=> any`; in other files a JSDoc `{any}` or `{*}`, or a JSDoc tag's type
 *                   holding `any` or `*` as a whole type (`@param {Array<any>}`, `@returns {Record<string, any>}`;
 *                   not `@param {Company}` or a description that says any).
 *
 * @param {object} input
 * @param {'reproducer'|'fixer'} input.role
 * @param {Array<{ path: string, kind: 'add'|'modify'|'delete', added: Array<{ line: number|null, text: string }>, from?: string }>}
 *   input.changes  As parseUnifiedDiff returns.
 * @param {string[]} [input.allowed=[]]  Paths the role may write ('/'-separated), e.g. ['test/nightshift/issue-929.test.js'].
 * @returns {{ ok: boolean, violations: Array<{ path: string, rule: string, line: number|null, text: string }> }}
 *   ok: no violation. File rules give line null and text ''; line rules give the added line's number and its text
 *   (trimmed, at most 200 characters). Order: by file, the file rule before its line rules, lines in order.
 * @throws {TypeError} for an unknown role, changes not an array of { path: non-empty string, kind, added: array, from: string when given },
 *   or allowed not an array of strings.
 * @example guardDiff({ role: 'fixer', allowed: ['test/nightshift/issue-929.test.js'], changes: [{ path: 'src/plugin/utc/index.js', kind: 'modify', added: [{ line: 3, text: 'x() // NOSONAR' }] }] })
 *   // → { ok: false, violations: [{ path: 'src/plugin/utc/index.js', rule: 'suppression', line: 3, text: 'x() // NOSONAR' }] }
 * @example guardDiff({ role: 'fixer', changes: [{ path: 'test/utc.test.js', kind: 'modify', added: [] }] })
 *   // → { ok: false, violations: [{ path: 'test/utc.test.js', rule: 'other_test', line: null, text: '' }] }
 * @example guardDiff({ role: 'fixer', changes: [{ path: 'src/b.js', from: 'test/a.test.js', kind: 'modify', added: [] }] })
 *   // → { ok: false, violations: [{ path: 'test/a.test.js', rule: 'other_test', line: null, text: '' }] }
 * @example guardDiff({ role: 'reproducer', allowed: ['proof.test.cjs'], changes: [{ path: 'proof.test.cjs', kind: 'add', added: [{ line: 1, text: "test('x', () => {})" }] }] })
 *   // → { ok: true, violations: [] }
 */
export function guardDiff(input) {
  const { role, changes, allowed = [] } = input ?? {};
  if (!GUARD_ROLES.includes(role)) throw new TypeError(`role must be one of ${GUARD_ROLES.join(', ')}`);
  if (!Array.isArray(allowed) || !allowed.every((p) => typeof p === 'string')) throw new TypeError('allowed must be an array of strings');
  if (!Array.isArray(changes) || !changes.every((c) => c && typeof c.path === 'string' && c.path !== ''
    && ['add', 'modify', 'delete'].includes(c.kind) && Array.isArray(c.added)
    && (c.from === undefined || typeof c.from === 'string'))) {
    throw new TypeError('changes must be an array of { path, kind, added }');
  }
  const allow = allowed.map(posix);
  const violations = [];
  for (const change of changes) {
    const path = posix(change.path);
    const from = change.from === undefined ? path : posix(change.from);
    if (from !== path) violations.push({ path: from, rule: pathRule(role, from, allow) ?? 'deleted_file', line: null, text: '' });
    const fileRule = change.kind === 'delete' ? 'deleted_file' : pathRule(role, path, allow);
    if (fileRule) violations.push({ path, rule: fileRule, line: null, text: '' });
    for (const added of change.added) {
      const text = String(added?.text ?? '');
      for (const rule of lineRules(path, text)) {
        violations.push({ path, rule, line: Number.isInteger(added?.line) ? added.line : null, text: text.trim().slice(0, 200) });
      }
    }
  }
  return { ok: violations.length === 0, violations };
}
