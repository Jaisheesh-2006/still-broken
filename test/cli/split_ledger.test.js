// Black-box tests of src/cli/split_ledger.js, written from its JSDoc contract only (tests by subagent).
// Git is a fake, except in one test that builds a throwaway repository in a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { RESTORE_FROM, splitLedger } from '../../src/cli/split_ledger.js';

const NIGHT = 'night-2026-12-20';
const TRIAL = 'trial-2026-12-21i';

// ---------- records whose bytes a JSON round trip would change ----------

const crlf = (issue, nightId) => Buffer.from(`{\r\n\t"nightId" : "${nightId}",\r\n\r\n   "title": "Z\u00fcrich \u2713 \u65e5\u672c \ud83c\udf19",\r\n "issue":${issue}  }\r\n\r\n`);
const spaced = (issue, nightId) => Buffer.from(`  {"zeta":1.0e0,"issue":   ${issue},"title":"caf\\u00e9 \\/ x","alpha":[ ],\n"nightId":"${nightId}"}`);
const byHand = (issue) => Buffer.from(`{ "title":"by hand",\r\n"issue":${issue} }\n`);
const nullNight = (issue) => Buffer.from(`{"nightId":   null, "issue":${issue}}`);

// ---------- helpers ----------

/** Every file under dir as { '/'-separated path: latin1 text }, which keeps each byte. */
function snapshot(dir) {
  if (!fs.existsSync(dir)) return {};
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  return Object.fromEntries(files
    .map((e) => path.join(e.parentPath, e.name))
    .map((file) => [path.relative(dir, file).split(path.sep).join('/'), fs.readFileSync(file).toString('latin1')])
    .sort(([a], [b]) => (a < b ? -1 : 1)));
}

const latin1 = (files) => Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.toString('latin1')]));

/**
 * A fake read-only git over the flat ledger files of one commit ({ '929.json': Buffer }). It answers ls-tree (with or
 * without --name-only and -z) and cat-file blob (by '<commit>:<path>' or by object id), and refuses everything else.
 */
function fakeGit(committed, { onCall } = {}) {
  const calls = [];
  const names = Object.keys(committed);
  const idOf = (name) => (names.indexOf(name) + 1).toString(16).padStart(40, '0');
  const git = async (cwd, args) => {
    calls.push({ cwd, args });
    onCall?.(args);
    if (args.includes('ls-tree')) {
      const prefix = args.some((a) => /:.*ledger\/?$/.test(a)) ? '' : 'runs/ledger/';
      const nameOnly = args.includes('--name-only') || args.includes('--name-status');
      const end = args.includes('-z') ? '\0' : '\n';
      return Buffer.from(names.map((n) => `${nameOnly ? '' : `100644 blob ${idOf(n)}\t`}${prefix}${n}${end}`).join(''));
    }
    if (args.includes('cat-file') && args.includes('blob')) {
      const wanted = args.at(-1);
      const name = names.find((n) => idOf(n) === wanted || wanted.endsWith(`/${n}`));
      if (name) return committed[name];
    }
    throw new Error(`unexpected git call: ${args.join(' ')}`);
  };
  return { git, calls };
}

/** A temp root whose name holds spaces, with the given files under runs/ledger. */
function setup(t, files = {}, committed = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'still broken split-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const ledger = path.join(root, 'runs', 'ledger');
  fs.mkdirSync(ledger, { recursive: true });
  const put = (name, bytes) => {
    fs.mkdirSync(path.dirname(path.join(ledger, name)), { recursive: true });
    fs.writeFileSync(path.join(ledger, name), bytes);
  };
  for (const [name, bytes] of Object.entries(files)) put(name, bytes);
  const printed = [];
  const env = { root, ledger, put, printed, snap: () => snapshot(ledger) };
  env.run = (over = {}) => {
    printed.length = 0;
    return splitLedger({ root, git: fakeGit(committed).git, print: (line) => printed.push(line), ...over });
  };
  return env;
}

/** Each flat record is still there, or its copy is in place with the same bytes. */
function assertNothingLost(env, flat) {
  for (const [name, { target, bytes }] of Object.entries(flat)) {
    if (fs.existsSync(path.join(env.ledger, name))) continue;
    assert.ok(fs.readFileSync(path.join(env.ledger, target)).equals(bytes), `${name} was removed before ${target} was in place`);
  }
}

// ---------- the move ----------

test('RESTORE_FROM names the commit and the night, frozen', () => {
  assert.deepEqual({ ...RESTORE_FROM }, { commit: '4e7143b', nightId: NIGHT });
  assert.ok(Object.isFrozen(RESTORE_FROM));
});

test('splitLedger: every copy and restored record is byte for byte its source, and the flat files are gone', async (t) => {
  const committed = {
    '7.json': crlf(7, NIGHT), // also flat, same bytes
    '929.json': spaced(929, NIGHT), // overwritten by the trial since
    '933.json': crlf(933, NIGHT), // no longer flat
    '50.json': spaced(50, 'another-night'), // another night's: not restored
    '51.json': byHand(51), // no night: not restored
    'README.md': Buffer.from('not a record'),
  };
  const env = setup(t, {
    '7.json': crlf(7, NIGHT),
    '929.json': spaced(929, TRIAL),
    '12.json': byHand(12),
    '13.json': nullNight(13),
  }, committed);

  const result = await env.run();
  assert.deepEqual(result, {
    exitCode: 0, copied: 4, restored: 2, already: 0, removed: 4, conflicts: [], nights: { [NIGHT]: 3, [TRIAL]: 1, manual: 2 },
  });
  assert.deepEqual(env.snap(), latin1({
    'manual/12.json': byHand(12),
    'manual/13.json': nullNight(13),
    [`${NIGHT}/7.json`]: crlf(7, NIGHT),
    [`${NIGHT}/929.json`]: spaced(929, NIGHT),
    [`${NIGHT}/933.json`]: crlf(933, NIGHT),
    [`${TRIAL}/929.json`]: spaced(929, TRIAL),
  }));
  assert.ok(env.printed.includes('split_ledger: 4 copied, 2 restored from 4e7143b, 0 already in place, 4 flat files removed'), JSON.stringify(env.printed));
  for (const line of [`${NIGHT}: 3 records`, `${TRIAL}: 1 records`, 'manual: 2 records']) assert.ok(env.printed.includes(line), line);
});

test('splitLedger: files that are not <digits>.json are left alone', async (t) => {
  const others = { 'notes.txt': Buffer.from('x\r\n'), 'abc.json': Buffer.from('{oops'), '12.json.bak': Buffer.from('{'), [`${TRIAL}/notes.md`]: Buffer.from('n') };
  const env = setup(t, { ...others, '12.json': spaced(12, TRIAL) });
  const result = await env.run();
  assert.equal(result.copied, 1);
  assert.deepEqual(env.snap(), latin1({ ...others, [`${TRIAL}/12.json`]: spaced(12, TRIAL) }));
});

test('splitLedger: git only reads, at the given commit, in the root; the given nightId is restored', async (t) => {
  const fake = fakeGit({ '1.json': crlf(1, 'n-other'), '2.json': crlf(2, NIGHT) });
  const env = setup(t);
  const result = await env.run({ git: fake.git, commit: 'abc1234', nightId: 'n-other' });
  assert.equal(result.restored, 1);
  assert.deepEqual(env.snap(), latin1({ 'n-other/1.json': crlf(1, 'n-other') }));
  assert.ok(env.printed.some((line) => line.includes('1 restored from abc1234')), JSON.stringify(env.printed));
  assert.ok(fake.calls.length > 0);
  for (const { cwd, args } of fake.calls) {
    assert.equal(path.resolve(cwd), env.root);
    assert.ok(Array.isArray(args) && (args.includes('ls-tree') || args.includes('cat-file')), JSON.stringify(args));
  }
  assert.ok(fake.calls.some(({ args }) => args.some((a) => a.startsWith('abc1234'))));
});

// ---------- order: read everything, copy, then remove ----------

test('splitLedger: nothing is written or removed while the sources are still being read', async (t) => {
  const env = setup(t, { '12.json': byHand(12), '929.json': spaced(929, TRIAL) });
  const before = env.snap();
  const seen = [];
  const { git } = fakeGit({ '929.json': spaced(929, NIGHT) }, { onCall: () => seen.push(env.snap()) });
  await env.run({ git });
  assert.ok(seen.length >= 2);
  for (const during of seen) assert.deepEqual(during, before);
});

test('splitLedger: at no moment is a flat file gone without its copy in place', async (t) => {
  const flat = {};
  for (let issue = 1; issue <= 30; issue += 1) {
    const night = issue % 2 ? NIGHT : TRIAL;
    flat[`${issue}.json`] = { target: `${night}/${issue}.json`, bytes: crlf(issue, night) };
  }
  const env = setup(t, Object.fromEntries(Object.entries(flat).map(([name, { bytes }]) => [name, bytes])));
  let running = true;
  let checks = 0;
  const watcher = (async () => {
    while (running) {
      assertNothingLost(env, flat);
      checks += 1;
      await new Promise((resolve) => { setImmediate(resolve); });
    }
  })();
  try {
    assert.equal((await env.run()).removed, 30);
  } finally {
    running = false;
    await watcher;
  }
  assert.ok(checks > 1);
  assertNothingLost(env, flat);
});

test('splitLedger: when a copy cannot be written it rejects and no record is lost', async (t) => {
  const env = setup(t, { '1.json': crlf(1, NIGHT), '2.json': crlf(2, TRIAL) });
  env.put(TRIAL, 'a file where the folder should go');
  await assert.rejects(env.run(), Error);
  assertNothingLost(env, {
    '1.json': { target: `${NIGHT}/1.json`, bytes: crlf(1, NIGHT) },
    '2.json': { target: `${TRIAL}/2.json`, bytes: crlf(2, TRIAL) },
  });
  assert.ok(fs.existsSync(path.join(env.ledger, '2.json')));
});

test('splitLedger: a copy that reads back different rejects, and its flat file is kept', async (t) => {
  const env = setup(t, { '1.json': crlf(1, TRIAL) });
  const nightDir = path.join(env.ledger, TRIAL) + path.sep;
  const originals = { sync: fs.readFileSync, async: fs.promises.readFile };
  const restore = () => {
    fs.readFileSync = originals.sync;
    fs.promises.readFile = originals.async;
    syncBuiltinESMExports();
  };
  t.after(restore);
  let corrupted = 0;
  const spoil = (file, data) => {
    if (!String(file).startsWith(nightDir)) return data;
    corrupted += 1;
    return typeof data === 'string' ? `${data} ` : Buffer.concat([data, Buffer.from(' ')]);
  };
  fs.readFileSync = (file, ...rest) => spoil(file, originals.sync(file, ...rest));
  fs.promises.readFile = async (file, ...rest) => spoil(file, await originals.async(file, ...rest));
  syncBuiltinESMExports();
  try {
    await assert.rejects(env.run(), Error);
  } finally {
    restore();
  }
  assert.ok(corrupted > 0, 'the copy was read back');
  assert.ok(fs.readFileSync(path.join(env.ledger, '1.json')).equals(crlf(1, TRIAL)));
});

// ---------- conflicts ----------

const CONFLICTS = [
  ['a target already there with other bytes than the flat file', {
    files: { '1.json': crlf(1, TRIAL), [`${TRIAL}/1.json`]: spaced(1, TRIAL) }, committed: {}, conflicts: [`${TRIAL}/1.json`],
  }],
  ['a target already there with other bytes than the commit', {
    files: { [`${NIGHT}/1.json`]: spaced(1, NIGHT) }, committed: { '1.json': crlf(1, NIGHT) }, conflicts: [`${NIGHT}/1.json`],
  }],
  ['a flat file and the commit with different bytes for one target', {
    files: { '1.json': spaced(1, NIGHT) }, committed: { '1.json': crlf(1, NIGHT) }, conflicts: [`${NIGHT}/1.json`],
  }],
  ['a target that conflicts with both sources is named once', {
    files: { '1.json': crlf(1, NIGHT), [`${NIGHT}/1.json`]: spaced(1, NIGHT) }, committed: { '1.json': crlf(1, NIGHT) }, conflicts: [`${NIGHT}/1.json`],
  }],
  ['several conflicts, by hand and by night', {
    files: { '1.json': byHand(1), 'manual/1.json': nullNight(1), '2.json': crlf(2, TRIAL), [`${TRIAL}/2.json`]: spaced(2, TRIAL) },
    committed: {},
    conflicts: ['manual/1.json', `${TRIAL}/2.json`],
  }],
];

for (const [name, { files, committed, conflicts }] of CONFLICTS) {
  test(`splitLedger: conflict, nothing changes: ${name}`, async (t) => {
    // 500 to 502 have no conflict of their own, and must stay where they are too.
    const env = setup(t, { ...files, '500.json': crlf(500, TRIAL), '501.json': byHand(501) }, { ...committed, '502.json': crlf(502, NIGHT) });
    const before = env.snap();
    const result = await env.run();
    assert.equal(result.exitCode, 1);
    assert.deepEqual([...result.conflicts].sort(), [...conflicts].sort());
    assert.deepEqual([result.copied, result.restored, result.removed, result.nights], [0, 0, 0, {}]);
    assert.deepEqual(env.snap(), before);
    for (const target of conflicts) assert.equal(env.printed.filter((l) => l === `conflict: ${target} already holds a different record`).length, 1, target);
    assert.ok(env.printed.includes('nothing was changed'), JSON.stringify(env.printed));
  });
}

// ---------- reruns ----------

test('splitLedger: a second run copies nothing and changes nothing', async (t) => {
  const committed = { '7.json': crlf(7, NIGHT), '929.json': spaced(929, NIGHT) };
  const env = setup(t, { '7.json': crlf(7, NIGHT), '929.json': spaced(929, TRIAL), '12.json': byHand(12) }, committed);
  const first = await env.run();
  assert.deepEqual([first.copied, first.restored, first.removed], [3, 1, 3]);
  const after = env.snap();
  const second = await env.run();
  assert.deepEqual(second, { exitCode: 0, copied: 0, restored: 0, already: 2, removed: 0, conflicts: [], nights: first.nights });
  assert.deepEqual(env.snap(), after);
});

test('splitLedger: a run after a partial one finishes the rest', async (t) => {
  const committed = { '1.json': crlf(1, NIGHT), '2.json': crlf(2, NIGHT), '3.json': crlf(3, NIGHT), '4.json': spaced(4, NIGHT) };
  const env = setup(t, {
    [`${NIGHT}/1.json`]: crlf(1, NIGHT), // copied and its flat file removed
    [`${NIGHT}/2.json`]: crlf(2, NIGHT), '2.json': crlf(2, NIGHT), // copied, flat file still there
    '3.json': crlf(3, NIGHT), // not copied yet
    '4.json': spaced(4, TRIAL), // not copied, and night 1's not restored
  }, committed);
  const result = await env.run();
  assert.deepEqual(result, { exitCode: 0, copied: 2, restored: 1, already: 2, removed: 3, conflicts: [], nights: { [NIGHT]: 4, [TRIAL]: 1 } });
  assert.deepEqual(env.snap(), latin1({
    [`${NIGHT}/1.json`]: crlf(1, NIGHT),
    [`${NIGHT}/2.json`]: crlf(2, NIGHT),
    [`${NIGHT}/3.json`]: crlf(3, NIGHT),
    [`${NIGHT}/4.json`]: spaced(4, NIGHT),
    [`${TRIAL}/4.json`]: spaced(4, TRIAL),
  }));
});

// ---------- errors ----------

for (const [name, bad] of [
  ['not JSON', '{ broken'],
  ['nightId a/b', '{"issue":2,"nightId":"a/b"}'],
  ['nightId ..', '{"issue":2,"nightId":".."}'],
  ['nightId a number', '{"issue":2,"nightId":5}'],
]) {
  test(`splitLedger: a bad flat record rejects and nothing is written: ${name}`, async (t) => {
    const env = setup(t, { '1.json': crlf(1, TRIAL), '2.json': Buffer.from(bad), '3.json': crlf(3, TRIAL) });
    const before = env.snap();
    await assert.rejects(env.run(), Error);
    assert.deepEqual(env.snap(), before);
  });
}

test('splitLedger: a committed record that is not JSON rejects and nothing is written', async (t) => {
  const env = setup(t, { '1.json': crlf(1, TRIAL) }, { '9.json': Buffer.from('{ broken') });
  const before = env.snap();
  await assert.rejects(env.run(), Error);
  assert.deepEqual(env.snap(), before);
});

test('splitLedger: a git error passes through and nothing is written', async (t) => {
  const env = setup(t, { '1.json': crlf(1, TRIAL) });
  const before = env.snap();
  await assert.rejects(env.run({ git: async () => { throw new Error('bad object 4e7143b'); } }), /bad object 4e7143b/);
  assert.deepEqual(env.snap(), before);
});

// ---------- the default git runner ----------

test('splitLedger: the real git restores a commit\'s exact bytes (throwaway repository)', async (t) => {
  const env = setup(t, { '1.json': crlf(1, NIGHT), '2.json': spaced(2, NIGHT) });
  const git = (...args) => execFileSync('git', [
    '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args,
  ], { cwd: env.root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--quiet');
  git('add', '--all');
  git('commit', '--quiet', '--no-verify', '-m', 'night 1');
  const commit = git('rev-parse', 'HEAD');
  env.put('1.json', spaced(1, TRIAL)); // a later trial overwrote it
  const result = await env.run({ git: undefined, commit });
  assert.deepEqual([result.copied, result.restored, result.removed], [2, 1, 2]);
  assert.deepEqual(env.snap(), latin1({
    [`${NIGHT}/1.json`]: crlf(1, NIGHT), [`${NIGHT}/2.json`]: spaced(2, NIGHT), [`${TRIAL}/1.json`]: spaced(1, TRIAL),
  }));
  await assert.rejects(env.run({ git: undefined, commit: 'f'.repeat(40) }), Error);
});
