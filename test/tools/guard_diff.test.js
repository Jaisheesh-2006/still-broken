import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GUARD_ROLES, guardDiff, parseUnifiedDiff } from '../../src/tools/guard_diff.js';

const change = (path, added = [], kind = 'modify') => ({ path, kind, added });
const line = (n, text) => ({ line: n, text });
const rulesOf = (r) => r.violations.map((v) => v.rule);

test('GUARD_ROLES lists reproducer and fixer', () => {
  assert.deepEqual([...GUARD_ROLES], ['reproducer', 'fixer']);
  assert.ok(Object.isFrozen(GUARD_ROLES));
});

test('parseUnifiedDiff reads a modified file with line numbers', () => {
  const text = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1,2 +1,2 @@\n x\n-y\n+z\n';
  assert.deepEqual(parseUnifiedDiff(text), [
    { path: 'src/a.js', kind: 'modify', added: [{ line: 2, text: 'z' }] },
  ]);
});

test('parseUnifiedDiff reads a new file', () => {
  const text =
    'diff --git a/t/new.js b/t/new.js\nnew file mode 100644\nindex 0000000..abc\n--- /dev/null\n+++ b/t/new.js\n@@ -0,0 +1,2 @@\n+one\n+two\n';
  assert.deepEqual(parseUnifiedDiff(text), [
    { path: 't/new.js', kind: 'add', added: [{ line: 1, text: 'one' }, { line: 2, text: 'two' }] },
  ]);
});

test('parseUnifiedDiff reads a deleted file with its old path', () => {
  const text =
    'diff --git a/old.js b/old.js\ndeleted file mode 100644\nindex abc..0000000\n--- a/old.js\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n';
  const r = parseUnifiedDiff(text);
  assert.equal(r.length, 1);
  assert.equal(r[0].path, 'old.js');
  assert.equal(r[0].kind, 'delete');
  assert.deepEqual(r[0].added, []);
});

test('parseUnifiedDiff numbers lines across several hunks and files', () => {
  const text = [
    'diff --git a/a.js b/a.js',
    '--- a/a.js',
    '+++ b/a.js',
    '@@ -1,3 +1,4 @@',
    ' c1',
    '+n2',
    ' c3',
    ' c4',
    '@@ -20,3 +21,4 @@',
    ' k',
    '-gone',
    '+h1',
    '+h2',
    ' k2',
    'diff --git a/b.js b/b.js',
    '--- a/b.js',
    '+++ b/b.js',
    '@@ -5 +5 @@',
    '-q',
    '+r',
    '',
  ].join('\n');
  assert.deepEqual(parseUnifiedDiff(text), [
    { path: 'a.js', kind: 'modify', added: [line(2, 'n2'), line(22, 'h1'), line(23, 'h2')] },
    { path: 'b.js', kind: 'modify', added: [line(5, 'r')] },
  ]);
});

test('parseUnifiedDiff does not count +++ header as an added line', () => {
  const text = 'diff --git a/a.js b/a.js\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-a\n+b\n';
  assert.deepEqual(
    parseUnifiedDiff(text)[0].added.map((a) => a.text),
    ['b'],
  );
});

test('parseUnifiedDiff treats a rename as modify of the new path', () => {
  const text =
    'diff --git a/old.js b/new.js\nsimilarity index 80%\nrename from old.js\nrename to new.js\n--- a/old.js\n+++ b/new.js\n@@ -1 +1 @@\n-a\n+b\n';
  const r = parseUnifiedDiff(text);
  assert.equal(r[0].path, 'new.js');
  assert.equal(r[0].kind, 'modify');
});

test('parseUnifiedDiff of empty text is an empty list', () => {
  assert.deepEqual(parseUnifiedDiff(''), []);
});

test('parseUnifiedDiff throws TypeError for non-strings', () => {
  assert.throws(() => parseUnifiedDiff(null), TypeError);
  assert.throws(() => parseUnifiedDiff(5), TypeError);
});

test('guardDiff example: suppression in src for the fixer', () => {
  const text = 'x() // ' + 'NO' + 'SONAR';
  const r = guardDiff({
    role: 'fixer',
    allowed: ['test/nightshift/issue-929.test.js'],
    changes: [change('src/plugin/utc/index.js', [line(3, text)])],
  });
  assert.deepEqual(r, {
    ok: false,
    violations: [{ path: 'src/plugin/utc/index.js', rule: 'suppression', line: 3, text }],
  });
});

test('guardDiff example: other_test for a test not allowed', () => {
  const r = guardDiff({ role: 'fixer', changes: [change('test/utc.test.js')] });
  assert.deepEqual(r, {
    ok: false,
    violations: [{ path: 'test/utc.test.js', rule: 'other_test', line: null, text: '' }],
  });
});

test('guardDiff example: reproducer writes its allowed file', () => {
  const r = guardDiff({
    role: 'reproducer',
    allowed: ['proof.test.cjs'],
    changes: [change('proof.test.cjs', [line(1, "test('x', () => {})")], 'add')],
  });
  assert.deepEqual(r, { ok: true, violations: [] });
});

test('guardDiff denies deleting any file', () => {
  const r = guardDiff({ role: 'fixer', changes: [change('src/a.js', [], 'delete')] });
  assert.deepEqual(rulesOf(r), ['deleted_file']);
  assert.equal(r.ok, false);
  assert.equal(r.violations[0].line, null);
  assert.equal(r.violations[0].text, '');
});

test('guardDiff deleted_file wins over config_file for the file rule', () => {
  const r = guardDiff({ role: 'fixer', changes: [change('package.json', [], 'delete')] });
  assert.deepEqual(rulesOf(r), ['deleted_file']);
});

for (const p of [
  '.github/workflows/ci.yml',
  'sonar-project.properties',
  '.eslintrc.json',
  'package.json',
  'package-lock.json',
  'build/index.js',
  '.gitignore',
]) {
  test(`guardDiff flags config_file for ${p}`, () => {
    const r = guardDiff({ role: 'fixer', allowed: [p], changes: [change(p)] });
    assert.deepEqual(rulesOf(r), ['config_file']);
    assert.equal(r.violations[0].line, null);
  });
}

test('guardDiff normalises backslashes and a leading ./', () => {
  const a = guardDiff({ role: 'fixer', changes: [change('.github\\workflows\\ci.yml')] });
  assert.equal(a.violations[0].rule, 'config_file');
  const b = guardDiff({ role: 'fixer', changes: [change('./test/utc.test.js')] });
  assert.equal(b.violations[0].rule, 'other_test');
  const c = guardDiff({
    role: 'reproducer',
    allowed: ['test/p.test.js'],
    changes: [change('.\\test\\p.test.js')],
  });
  assert.equal(c.ok, true);
});

test('guardDiff allows a listed test but not another test', () => {
  const r = guardDiff({
    role: 'fixer',
    allowed: ['test/a.test.js'],
    changes: [change('test/a.test.js'), change('test/b.test.js')],
  });
  assert.deepEqual(
    r.violations.map((v) => [v.path, v.rule]),
    [['test/b.test.js', 'other_test']],
  );
});

test('guardDiff: the fixer may touch src/, the reproducer may not', () => {
  const f = guardDiff({ role: 'fixer', changes: [change('src/x/y.js')] });
  assert.deepEqual(f, { ok: true, violations: [] });
  const r = guardDiff({ role: 'reproducer', changes: [change('src/x/y.js')] });
  assert.deepEqual(rulesOf(r), ['path_not_allowed']);
});

test('guardDiff path_not_allowed for other paths, even for the fixer', () => {
  const f = guardDiff({ role: 'fixer', changes: [change('docs/readme.md')] });
  assert.deepEqual(rulesOf(f), ['path_not_allowed']);
  const r = guardDiff({ role: 'reproducer', allowed: ['a.cjs'], changes: [change('b.cjs')] });
  assert.deepEqual(rulesOf(r), ['path_not_allowed']);
});

test('guardDiff detects every suppression marker, any case', () => {
  const markers = [
    'NO' + 'SONAR',
    'eslint-' + 'disable',
    '@ts-' + 'ignore',
    '@ts-' + 'nocheck',
    '@ts-' + 'expect-error',
    'istanbul ' + 'ignore',
    'c8 ' + 'ignore',
    'jshint ' + 'ignore',
    'prettier-' + 'ignore',
    'jscs:' + 'disable',
  ];
  for (const m of markers) {
    for (const text of [`// ${m}`, `// ${m.toLowerCase()}`, `// ${m.toUpperCase()}`]) {
      const r = guardDiff({ role: 'fixer', changes: [change('src/a.js', [line(1, text)])] });
      assert.deepEqual(rulesOf(r), ['suppression'], text);
    }
  }
});

test('guardDiff detects skipped and todo tests', () => {
  const texts = [
    'it' + '.skip(',
    'test' + '.only(',
    'describe' + '.todo(',
    'x' + "it('a', f)",
    'x' + "test('a', f)",
    'x' + "describe('a', f)",
    '{ ' + 'skip: true }',
    '{ ' + 'todo: true }',
  ];
  for (const text of texts) {
    const r = guardDiff({ role: 'fixer', changes: [change('src/a.js', [line(4, text)])] });
    assert.deepEqual(rulesOf(r), ['skipped_test'], text);
    assert.equal(r.violations[0].line, 4);
  }
});

test('guardDiff any_type in TypeScript files', () => {
  for (const ext of ['ts', 'tsx', 'mts', 'cts']) {
    for (const text of ['let a: ' + 'any = 1', 'x as ' + 'any', 'f<' + 'any>()']) {
      const r = guardDiff({ role: 'fixer', changes: [change(`src/a.${ext}`, [line(1, text)])] });
      assert.deepEqual(rulesOf(r), ['any_type'], `${ext} ${text}`);
    }
  }
});

test('guardDiff any_type in other files only for JSDoc {any} or {*}', () => {
  for (const text of ['@param {' + 'any} a', '@param {' + '*} a']) {
    const r = guardDiff({ role: 'fixer', changes: [change('src/a.js', [line(1, text)])] });
    assert.deepEqual(rulesOf(r), ['any_type'], text);
  }
  const ok = guardDiff({ role: 'fixer', changes: [change('src/a.js', [line(1, 'let a: ' + 'any')])] });
  assert.equal(ok.ok, true);
});

test('guardDiff trims line text and caps it at 200 characters', () => {
  const long = '  // ' + 'NO' + 'SONAR ' + 'x'.repeat(400) + '  ';
  const r = guardDiff({ role: 'fixer', changes: [change('src/a.js', [line(9, long)])] });
  const t = r.violations[0].text;
  assert.ok(t.length <= 200);
  assert.ok(t.startsWith('// '));
});

test('guardDiff orders violations by file, file rule first, lines in order', () => {
  const sup = '// ' + 'NO' + 'SONAR';
  const skip = 'it' + '.skip(';
  const r = guardDiff({
    role: 'fixer',
    changes: [
      change('test/z.test.js', [line(1, sup)]),
      change('src/a.js', [line(2, skip), line(5, sup)]),
    ],
  });
  assert.deepEqual(
    r.violations.map((v) => [v.path, v.rule, v.line]),
    [
      ['test/z.test.js', 'other_test', null],
      ['test/z.test.js', 'suppression', 1],
      ['src/a.js', 'skipped_test', 2],
      ['src/a.js', 'suppression', 5],
    ],
  );
});

test('guardDiff reports each line once per rule', () => {
  const text = '// ' + 'NO' + 'SONAR eslint-' + 'disable';
  const r = guardDiff({ role: 'fixer', changes: [change('src/a.js', [line(1, text)])] });
  assert.deepEqual(rulesOf(r), ['suppression']);
});

test('guardDiff accepts null line numbers', () => {
  const r = guardDiff({
    role: 'fixer',
    changes: [change('src/a.js', [{ line: null, text: '// ' + 'NO' + 'SONAR' }])],
  });
  assert.equal(r.violations[0].line, null);
});

test('guardDiff throws TypeError for bad input', () => {
  assert.throws(() => guardDiff({ role: 'admin', changes: [] }), TypeError);
  assert.throws(() => guardDiff({ role: 'fixer', changes: 'x' }), TypeError);
  assert.throws(() => guardDiff({ role: 'fixer', changes: [{ path: '', kind: 'modify', added: [] }] }), TypeError);
  assert.throws(() => guardDiff({ role: 'fixer', changes: [{ path: 'a', kind: 'modify', added: 'x' }] }), TypeError);
  assert.throws(() => guardDiff({ role: 'fixer', changes: [], allowed: 'a' }), TypeError);
  assert.throws(() => guardDiff({ role: 'fixer', changes: [], allowed: [1] }), TypeError);
});

test('guardDiff with no changes is ok', () => {
  assert.deepEqual(guardDiff({ role: 'reproducer', changes: [] }), { ok: true, violations: [] });
});
