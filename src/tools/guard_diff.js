/** The roles whose edits are guarded, and what each may touch. */
export const GUARD_ROLES = Object.freeze(['reproducer', 'fixer']);

/** Config whose change could make a check pass without fixing anything. Matched against '/'-separated paths. */
const CONFIG_FILES = [
  /^\.github\//, /(^|\/)sonar-project\.properties$/, /(^|\/)\.sonarcloud\.properties$/, /^package(-lock)?\.json$/,
  /(^|\/)\.eslintrc(\.\w+)?$/, /(^|\/)\.eslintignore$/, /(^|\/)eslint\.config\.\w+$/, /(^|\/)babel\.config\.\w+$/,
  /(^|\/)\.babelrc(\.\w+)?$/, /(^|\/)jest\.config\.\w+$/, /(^|\/)karma[\w.-]*\.js$/, /(^|\/)tsconfig[\w.-]*\.json$/,
  /(^|\/)\.npmrc$/, /(^|\/)\.gitattributes$/, /(^|\/)\.gitignore$/, /^build\//,
];
const SUPPRESSION = /NOSONAR|eslint-disable|@ts-(?:ignore|nocheck|expect-error)|istanbul\s+ignore|c8\s+ignore|jshint\s+ignore|prettier-ignore|jscs:disable/i;
const SKIP = /\b(?:it|test|describe)\.(?:skip|only|todo)\s*\(|\bx(?:it|test|describe)\s*\(|\bskip\s*:\s*true\b|\btodo\s*:\s*true\b/;
const ANY_TS = /:\s*any\b|\bas\s+any\b|<any>/;
const ANY_JSDOC = /\{\s*any\s*\}|\{\s*\*\s*\}/;

const posix = (p) => String(p).replaceAll('\\', '/').replace(/^\.\//, '');

/**
 * Reads `git diff` output (unified format, as `git diff --no-color` or `git diff --no-color HEAD` prints it) into the
 * changes guardDiff checks. Pure.
 * @param {string} text
 * @returns {Array<{ path: string, kind: 'add'|'modify'|'delete', added: Array<{ line: number, text: string }> }>}
 *   One entry per file, in diff order. path: the new path ('b/...' without 'b/'; the old one for a deleted file).
 *   kind: 'add' for 'new file mode', 'delete' for 'deleted file mode', else 'modify'. added: each '+' line of the
 *   hunks (not the '+++' header), without its '+', with its line number in the new file (from the '@@ -a,b +c,d @@'
 *   header; context lines count, '-' lines don't). A rename counts as a 'modify' of the new path.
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

function lineRules(path, text) {
  const rules = [];
  if (SUPPRESSION.test(text)) rules.push('suppression');
  if (SKIP.test(text)) rules.push('skipped_test');
  if (/\.(?:ts|tsx|mts|cts)$/.test(path) ? ANY_TS.test(text) : ANY_JSDOC.test(text)) rules.push('any_type');
  return rules;
}

/**
 * Checks an agent's changes before they become a PR (and, through hook_guard, before each edit happens). Pure.
 *
 * Per changed file (path '\\' → '/', a leading './' dropped), first matching rule wins for the file itself:
 *   'deleted_file'      kind 'delete' (no agent deletes a file).
 *   'config_file'       CI, SonarQube, lint, Babel, Jest, Karma, TypeScript, npm or git config, package.json, the
 *                       lock file, or anything under build/ (.github/**, sonar-project.properties, .eslintrc*, ...).
 *   'other_test'        a path under test/ that is not in `allowed`.
 *   'path_not_allowed'  any other path not allowed: the Reproducer may touch only `allowed`; the Fixer also any path
 *                       under src/.
 * and per added line of a file (each line once per rule):
 *   'suppression'   NOSONAR, eslint-disable, @ts-ignore, @ts-nocheck, @ts-expect-error, istanbul ignore, c8 ignore,
 *                   jshint ignore, prettier-ignore, jscs:disable (any case).
 *   'skipped_test'  it/test/describe .skip( .only( .todo(, xit( xtest( xdescribe(, `skip: true`, `todo: true`.
 *   'any_type'      in .ts/.tsx/.mts/.cts files `: any`, `as any`, `<any>`; in other files a JSDoc `{any}` or `{*}`.
 *
 * @param {object} input
 * @param {'reproducer'|'fixer'} input.role
 * @param {Array<{ path: string, kind: 'add'|'modify'|'delete', added: Array<{ line: number|null, text: string }> }>}
 *   input.changes  As parseUnifiedDiff returns.
 * @param {string[]} [input.allowed=[]]  Paths the role may write ('/'-separated), e.g. ['test/nightshift/issue-929.test.js'].
 * @returns {{ ok: boolean, violations: Array<{ path: string, rule: string, line: number|null, text: string }> }}
 *   ok: no violation. File rules give line null and text ''; line rules give the added line's number and its text
 *   (trimmed, at most 200 characters). Order: by file, the file rule before its line rules, lines in order.
 * @throws {TypeError} for an unknown role, changes not an array of { path: non-empty string, kind, added: array },
 *   or allowed not an array of strings.
 * @example guardDiff({ role: 'fixer', allowed: ['test/nightshift/issue-929.test.js'], changes: [{ path: 'src/plugin/utc/index.js', kind: 'modify', added: [{ line: 3, text: 'x() // NOSONAR' }] }] })
 *   // → { ok: false, violations: [{ path: 'src/plugin/utc/index.js', rule: 'suppression', line: 3, text: 'x() // NOSONAR' }] }
 * @example guardDiff({ role: 'fixer', changes: [{ path: 'test/utc.test.js', kind: 'modify', added: [] }] })
 *   // → { ok: false, violations: [{ path: 'test/utc.test.js', rule: 'other_test', line: null, text: '' }] }
 * @example guardDiff({ role: 'reproducer', allowed: ['proof.test.cjs'], changes: [{ path: 'proof.test.cjs', kind: 'add', added: [{ line: 1, text: "test('x', () => {})" }] }] })
 *   // → { ok: true, violations: [] }
 */
export function guardDiff(input) {
  const { role, changes, allowed = [] } = input ?? {};
  if (!GUARD_ROLES.includes(role)) throw new TypeError(`role must be one of ${GUARD_ROLES.join(', ')}`);
  if (!Array.isArray(allowed) || !allowed.every((p) => typeof p === 'string')) throw new TypeError('allowed must be an array of strings');
  if (!Array.isArray(changes) || !changes.every((c) => c && typeof c.path === 'string' && c.path !== ''
    && ['add', 'modify', 'delete'].includes(c.kind) && Array.isArray(c.added))) {
    throw new TypeError('changes must be an array of { path, kind, added }');
  }
  const allow = allowed.map(posix);
  const violations = [];
  for (const change of changes) {
    const path = posix(change.path);
    let fileRule = null;
    if (change.kind === 'delete') fileRule = 'deleted_file';
    else if (CONFIG_FILES.some((re) => re.test(path))) fileRule = 'config_file';
    else if (path.startsWith('test/') && !allow.includes(path)) fileRule = 'other_test';
    else if (!isAllowedPath(role, path, allow)) fileRule = 'path_not_allowed';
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
