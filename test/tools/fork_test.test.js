import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compileFunction } from 'node:vm';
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

test('toForkTest maps locales: bare without .default, assigned with it (contract example)', () => {
  const out = toForkTest({ issue: 961, source: "const dayjs = require('dayjs');\nrequire('dayjs/locale/de');\nconst fr = require('dayjs/locale/fr');\n" });
  assert.equal(out.ok, true);
  assert.equal(
    out.text,
    '// Written by Still Broken? from a reproducing test #961\n\n'
      + "const dayjs = require('../../src').default;\nrequire('../../src/locale/de');\nconst fr = require('../../src/locale/fr').default;\n",
  );
});

test('toForkTest keeps .default for a locale passed as an argument', () => {
  const out = toForkTest({ issue: 961, source: "const dayjs = require('dayjs');\ndayjs.locale(require('dayjs/locale/zh-cn'));\n" });
  assert.equal(out.ok, true);
  assert.ok(out.text.endsWith("dayjs.locale(require('../../src/locale/zh-cn').default);\n"), out.text);
});

test('toForkTest keeps the quote of a locale require', () => {
  const out = toForkTest({ issue: 961, source: 'require("dayjs/locale/la");\nconst la = require("dayjs/locale/la");\n' });
  assert.equal(out.ok, true);
  assert.ok(out.text.endsWith('\n\nrequire("../../src/locale/la");\nconst la = require("../../src/locale/la").default;\n'), out.text);
});

test('toForkTest rejects a locale name that is not lower-case letters, digits and -', () => {
  for (const module of ['dayjs/locale/DE', 'dayjs/locale/de.js', 'dayjs/locale/a/b', 'dayjs/locale/../index', 'dayjs/plugin/../locale/de']) {
    assert.deepEqual(toForkTest({ issue: 1, source: `require('${module}');` }), { ok: false, reason: 'require_not_allowed', module });
  }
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

// ---------- tz and bodyStartLine ----------

const SHIM_PROOF = "const test = require('node:test');\nconst dayjs = require('dayjs');\ntest('x', () => {});\n";
const PLAIN_PROOF = "const dayjs = require('dayjs');\nconsole.log(dayjs);\n";

/** The 1-based line of `text` that is `line` (the rewritten first line of the proof); asserts it is unique. */
function lineOf(text, line) {
  const lines = text.split('\n');
  const at = lines.indexOf(line);
  assert.ok(at >= 0, `line ${line} not in text`);
  assert.equal(lines.lastIndexOf(line), at, `line ${line} is not unique`);
  return at + 1;
}

test('toForkTest with tz undefined, null or UTC gives the text without a zone block', () => {
  for (const source of [SHIM_PROOF, PLAIN_PROOF]) {
    const old = toForkTest({ issue: 929, source });
    for (const tz of [null, 'UTC']) {
      const out = toForkTest({ issue: 929, source, tz });
      assert.deepEqual(out, old, `tz ${tz}`);
    }
    assert.ok(!old.text.includes('zoneProcess'));
    assert.ok(!old.text.includes('beforeAll'));
    assert.ok(!old.text.includes('afterAll'));
  }
});

test('toForkTest bodyStartLine is 3 with neither shim nor zone block', () => {
  const out = toForkTest({ issue: 929, source: PLAIN_PROOF });
  assert.equal(out.bodyStartLine, 3);
  assert.equal(out.text.split('\n')[2], "const dayjs = require('../../src').default;");
});

test('toForkTest bodyStartLine is the proof\'s first line with the shim', () => {
  const out = toForkTest({ issue: 929, source: SHIM_PROOF });
  assert.equal(out.ok, true);
  assert.equal(out.bodyStartLine, lineOf(out.text, 'const test = nodeTest;'));
  assert.ok(out.bodyStartLine > 3);
  assert.equal(out.text.split('\n')[out.bodyStartLine - 2], '', 'a blank line before the proof');
});

test('toForkTest adds a zone block for another zone, with the zone quoted (contract example)', () => {
  const out = toForkTest({ issue: 1272, tz: 'America/New_York', source: "const test = require('node:test');\ntest('x', () => {});\n" });
  assert.equal(out.ok, true);
  assert.equal(out.path, 'test/nightshift/issue-1272.test.js');
  assert.ok(out.text.startsWith('// Written by Still Broken? from a reproducing test #1272\n'));
  assert.ok(out.text.includes("zoneProcess.env.TZ = 'America/New_York'"));
  assert.ok(out.text.includes("require('module').createRequire(__filename)('process')"));
  assert.ok(out.text.includes('beforeAll('));
  assert.ok(out.text.includes('afterAll('));
  assert.ok(out.text.includes('// Runs in America/New_York'));
  assert.ok(out.text.endsWith("\n\nconst test = nodeTest;\ntest('x', () => {});\n"));
  assert.ok(!out.text.endsWith('\n\n'));
  // The shim comes before the zone block, the zone block before the proof.
  assert.ok(out.text.indexOf('const nodeTest') < out.text.indexOf('zoneProcess'));
  assert.ok(out.text.indexOf('zoneProcess') < out.text.indexOf('const test = nodeTest;'));
  assert.equal(out.bodyStartLine, 24);
  assert.equal(out.bodyStartLine, lineOf(out.text, 'const test = nodeTest;'));
});

test('toForkTest zone block without the shim: bodyStartLine still points at the proof', () => {
  const out = toForkTest({ issue: 5, tz: 'Asia/Tokyo', source: PLAIN_PROOF });
  assert.equal(out.ok, true);
  assert.ok(!out.text.includes('nodeTest'));
  assert.ok(out.text.includes("zoneProcess.env.TZ = 'Asia/Tokyo'"));
  assert.equal(out.bodyStartLine, lineOf(out.text, "const dayjs = require('../../src').default;"));
  assert.ok(out.bodyStartLine > 3);
  assert.equal(out.text.split('\n')[out.bodyStartLine - 2], '', 'a blank line before the proof');
  assert.ok(out.text.endsWith("const dayjs = require('../../src').default;\nconsole.log(dayjs);\n"));
});

test('toForkTest keeps the zone in the text and the line count for zones with + - _ and digits', () => {
  for (const tz of ['Etc/GMT+5', 'Etc/GMT-14', 'America/Port_of_Spain', 'America/Argentina/Buenos_Aires']) {
    const out = toForkTest({ issue: 9, tz, source: SHIM_PROOF });
    assert.equal(out.ok, true, tz);
    assert.ok(out.text.includes(`zoneProcess.env.TZ = '${tz}'`), tz);
    assert.equal(out.bodyStartLine, lineOf(out.text, 'const test = nodeTest;'), tz);
  }
});

test('toForkTest throws TypeError for a bad tz', () => {
  const bad = ['', 'Mars/Olympus_Mons', "America/New_York'; process.exit(1); '", 'America/New York', 'Europe\\Paris', 42, {}, ['UTC']];
  for (const tz of bad) {
    assert.throws(() => toForkTest({ issue: 1, source: SHIM_PROOF, tz }), TypeError, `tz ${JSON.stringify(tz)}`);
  }
});

test('toForkTest still rejects another module when a tz is given', () => {
  assert.deepEqual(toForkTest({ issue: 1, source: "require('fs')", tz: 'America/New_York' }), {
    ok: false,
    reason: 'require_not_allowed',
    module: 'fs',
  });
});

// ---------- mock.timers ----------

const FREEZE = "test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });";
const frozenProof = (...body) => ["const test = require('node:test');", "test('x', () => {", ...body.map((l) => `  ${l}`), '});', ''].join('\n');

/** Runs a converted test with a fake require and Jest's globals: the modules required, and the calls made on mockdate. */
function runConverted(text) {
  const seen = { required: [], set: [], resets: 0, tests: [] };
  const mockdate = {
    set: (now) => { seen.set.push(Number(now)); },
    reset: () => { seen.resets += 1; },
  };
  mockdate.default = mockdate;
  const fakeRequire = (name) => {
    seen.required.push(name);
    if (name !== 'mockdate') throw new Error(`unexpected require ${name}`);
    return mockdate;
  };
  const it = (name, fn) => {
    seen.tests.push(name);
    fn();
  };
  const describe = (name, fn) => fn();
  // Jest's it and describe are globals: reachable bare and as properties of global.
  compileFunction(text, ['require', 'global', 'it', 'describe'])(fakeRequire, { it, describe }, it, describe);
  return seen;
}

test('toForkTest adds the mock.timers shim only when the proof writes mock.timers', () => {
  const plain = toForkTest({ issue: 929, source: SHIM_PROOF });
  assert.ok(!plain.text.includes('mockdate'));
  assert.ok(!plain.text.includes('timers'));
  const out = toForkTest({ issue: 929, source: frozenProof(FREEZE) });
  assert.equal(out.ok, true);
  assert.match(out.text, /require\(['"]mockdate['"]\)/);
  assert.ok(out.text.indexOf('mockdate') < out.text.indexOf('const test = nodeTest;'), 'the shim is above the proof');
  assert.ok(out.text.endsWith(`const test = nodeTest;\ntest('x', () => {\n  ${FREEZE}\n});\n`), 'the proof stays as written');
});

test('toForkTest: bodyStartLine counts the mock.timers shim, with and without a zone block', () => {
  const plain = toForkTest({ issue: 929, source: SHIM_PROOF });
  for (const tz of [undefined, 'America/New_York']) {
    const out = toForkTest({ issue: 929, source: frozenProof(FREEZE), tz });
    assert.equal(out.bodyStartLine, lineOf(out.text, 'const test = nodeTest;'), String(tz));
    assert.equal(out.text.split('\n')[out.bodyStartLine - 2], '', 'a blank line before the proof');
    assert.ok(out.bodyStartLine > plain.bodyStartLine, 'the shim is longer than the plain one');
  }
});

test('mock.timers shim: enable freezes mockdate at now (a Date or milliseconds, default 0) and reset resets it', () => {
  const text = toForkTest({
    issue: 929,
    source: frozenProof(FREEZE, 'test.mock.timers.reset();', "test.mock.timers.enable({ apis: ['Date'], now: 1234 });", "test.mock.timers.enable({ apis: ['Date'] });"),
  }).text;
  const seen = runConverted(text);
  assert.deepEqual(seen.tests, ['x']);
  assert.deepEqual(seen.required, ['mockdate']);
  assert.deepEqual(seen.set, [Date.UTC(2020, 9, 15, 12), 1234, 0]);
  assert.equal(seen.resets, 1);
});

test('mock.timers shim: mock can be destructured from node:test', () => {
  const source = "const { test, mock } = require('node:test');\ntest('y', () => {\n  mock.timers.enable({ now: 5 });\n  mock.timers.reset();\n});\n";
  const seen = runConverted(toForkTest({ issue: 929, source }).text);
  assert.deepEqual(seen.tests, ['y']);
  assert.deepEqual(seen.set, [5]);
  assert.equal(seen.resets, 1);
});

// ---------- the zone block runs (a Jest-like harness in a child process; nothing from the fork) ----------

const HARNESS = fileURLToPath(new URL('../fixtures/fork_test/zone_harness.cjs', import.meta.url));
const ZONE_PROOF = [
  "const test = require('node:test');",
  "test('in New York', () => {",
  '  if (new Date(Date.UTC(2020, 0, 15)).getTimezoneOffset() !== 300) throw new Error("not in New York");',
  '});',
  '',
].join('\n');

async function runInHarness(t, text, startTz) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'still broken zone '));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const file = path.join(dir, 'issue-1272.test.cjs');
  await writeFile(file, text);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'TZ') delete env[key];
  if (startTz !== null) env.TZ = startTz;
  const { stdout } = await promisify(execFile)(process.execPath, [HARNESS, file], { env, timeout: 30000, windowsHide: true });
  return JSON.parse(stdout.trim());
}

test('zone block: the file runs in tz under a UTC process and puts TZ back after', async (t) => {
  const out = toForkTest({ issue: 1272, tz: 'America/New_York', source: ZONE_PROOF });
  const seen = await runInHarness(t, out.text, 'UTC');
  assert.equal(seen.before.tz, 'UTC');
  assert.equal(seen.before.janOffset, 0);
  assert.equal(seen.during.tz, 'America/New_York');
  assert.equal(seen.during.janOffset, 300);
  assert.deepEqual(seen.tests, ['in New York']);
  assert.deepEqual(seen.after, seen.before);
});

test('zone block: with TZ unset, afterAll leaves TZ unset and the original zone back', async (t) => {
  const out = toForkTest({ issue: 1272, tz: 'America/New_York', source: ZONE_PROOF });
  const seen = await runInHarness(t, out.text, null);
  assert.equal(seen.before.tz, null);
  assert.equal(seen.during.janOffset, 300);
  assert.deepEqual(seen.tests, ['in New York']);
  assert.equal(seen.after.tz, null);
  assert.equal(seen.after.zone, seen.before.zone);
  assert.equal(seen.after.janOffset, seen.before.janOffset);
});
