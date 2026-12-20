import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FORK_TEST_DIR,
  FORK_TEST_HEADER,
  forkTestPath,
  toForkTest,
} from '../../src/tools/fork_test.js';

test('constants', () => {
  assert.equal(FORK_TEST_DIR, 'test/nightshift');
  assert.equal(FORK_TEST_HEADER, '// Written by Still Broken? from a reproducing test');
});

test('forkTestPath builds the path', () => {
  assert.equal(forkTestPath(929), 'test/nightshift/issue-929.test.js');
  assert.equal(forkTestPath(1), 'test/nightshift/issue-1.test.js');
});

test('forkTestPath throws TypeError for a bad issue', () => {
  for (const bad of [0, -3, 1.5, '929', NaN, null, undefined]) {
    assert.throws(() => forkTestPath(bad), TypeError);
  }
});

test('toForkTest maps dayjs and a header, no shim without node:test', () => {
  const out = toForkTest({ issue: 929, source: "const dayjs = require('dayjs');\nconsole.log(dayjs);\n" });
  assert.equal(out.ok, true);
  assert.equal(out.path, 'test/nightshift/issue-929.test.js');
  assert.equal(
    out.text,
    "// Written by Still Broken? from a reproducing test #929\n\nconst dayjs = require('../../src').default;\nconsole.log(dayjs);\n",
  );
  assert.ok(!out.text.includes('nodeTest'));
});

test('toForkTest maps dayjs plugins', () => {
  const out = toForkTest({ issue: 5, source: "const p = require('dayjs/plugin/utc');\n" });
  assert.equal(out.ok, true);
  assert.ok(out.text.includes("const p = require('../../src/plugin/utc').default;"));
});

test('toForkTest maps assert in every spelling', () => {
  const cases = [
    ["require('node:assert')", "require('assert')"],
    ["require('assert')", "require('assert')"],
    ["require('node:assert/strict')", "require('assert').strict"],
    ["require('assert/strict')", "require('assert').strict"],
  ];
  for (const [from, to] of cases) {
    const out = toForkTest({ issue: 2, source: `const a = ${from};\n` });
    assert.equal(out.ok, true);
    assert.ok(out.text.endsWith(`const a = ${to};\n`), `${from} → ${out.text}`);
  }
});

test('toForkTest maps double-quoted requires too', () => {
  const out = toForkTest({
    issue: 3,
    source: 'const d = require("dayjs");\nconst u = require("dayjs/plugin/utc");\nconst a = require("node:assert/strict");\n',
  });
  assert.equal(out.ok, true);
  assert.match(out.text, /require\(['"]\.\.\/\.\.\/src['"]\)\.default/);
  assert.match(out.text, /require\(['"]\.\.\/\.\.\/src\/plugin\/utc['"]\)\.default/);
  assert.match(out.text, /require\(['"]assert['"]\)\.strict/);
  assert.ok(!out.text.includes('"dayjs"'));
});

test('toForkTest adds the node:test shim and maps both spellings', () => {
  for (const mod of ['node:test', 'test']) {
    const source = `const test = require('${mod}');\nconst dayjs = require('dayjs');\ntest('x', () => {});\n`;
    const out = toForkTest({ issue: 929, source });
    assert.equal(out.ok, true);
    assert.ok(out.text.startsWith('// Written by Still Broken? from a reproducing test #929\n'));
    assert.ok(out.text.includes('nodeTest'));
    assert.ok(out.text.includes('const test = nodeTest;'));
    assert.ok(out.text.endsWith("const dayjs = require('../../src').default;\ntest('x', () => {});\n"));
    assert.ok(!out.text.includes("require('node:test')"));
    assert.ok(out.text.includes('\n\nconst test = nodeTest;'));
  }
});

test('toForkTest shim is only defined once and wires it, describe and it', () => {
  const out = toForkTest({ issue: 7, source: "const { describe, it } = require('node:test');\nit('a', () => {});\n" });
  assert.equal(out.ok, true);
  assert.ok(out.text.includes('const { describe, it } = nodeTest;'));
  assert.equal(out.text.split('const nodeTest').length - 1, 1);
});

test('toForkTest ends with exactly one newline', () => {
  const out = toForkTest({ issue: 4, source: "const d = require('dayjs');\n\n\n" });
  assert.equal(out.ok, true);
  assert.ok(out.text.endsWith('\n'));
  assert.ok(!out.text.endsWith('\n\n'));
  const out2 = toForkTest({ issue: 4, source: "const d = require('dayjs');" });
  assert.ok(out2.text.endsWith(';\n'));
  assert.ok(!out2.text.endsWith('\n\n'));
});

test('toForkTest leaves every other character of the proof as written', () => {
  const source = "const d = require('dayjs');\n// keep   spaces\tand 'dayjs' in strings\nd('x');\n";
  const out = toForkTest({ issue: 8, source });
  assert.ok(out.text.includes("// keep   spaces\tand 'dayjs' in strings\nd('x');\n"));
});

test('toForkTest rejects any other module', () => {
  assert.deepEqual(toForkTest({ issue: 1, source: "require('fs')" }), {
    ok: false,
    reason: 'require_not_allowed',
    module: 'fs',
  });
  const out = toForkTest({ issue: 1, source: "const d = require('dayjs');\nconst c = require(\"child_process\");\n" });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'require_not_allowed');
  assert.equal(out.module, 'child_process');
});

test('toForkTest throws TypeError on bad input', () => {
  assert.throws(() => toForkTest({ issue: 1, source: '' }), TypeError);
  assert.throws(() => toForkTest({ issue: 1, source: 42 }), TypeError);
  assert.throws(() => toForkTest({ issue: 0, source: 'x' }), TypeError);
  assert.throws(() => toForkTest({ issue: 'a', source: 'x' }), TypeError);
});
