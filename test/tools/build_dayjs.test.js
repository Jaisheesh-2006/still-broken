// Black-box tests of src/tools/build_dayjs.js, written from its JSDoc contract only (tests by subagent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BUILD_VERSION, buildDayjs } from '../../src/tools/build_dayjs.js';
import { runRepro } from '../../src/tools/run_repro.js';
import { PROOF, shaOf, tempDir, writeFakeBabel, writeFiles } from '../fixtures/bisect/fakes.js';

const SHA = shaOf(1);

/** A tiny dayjs: the core, a shared file, a folder plugin, a single-file plugin and a locale that uses dayjs itself. */
const SOURCES = {
  'src/index.js': "import C from './constant';\nconst dayjs = () => C;\ndayjs.locales = {};\nexport default dayjs;\n",
  'src/constant.js': "export default 'fixed';\n",
  'src/plugin/utc/index.js': "import C from '../../constant';\nexport default () => `utc ${C}`;\n",
  'src/locale/fr.js': "import dayjs from 'dayjs';\nconst locale = { name: 'fr' };\ndayjs.locales.fr = locale;\nexport default locale;\n",
};

async function setup(t, files = SOURCES) {
  const root = await tempDir(t);
  const dirs = { sourceDir: path.join(root, 'work tree'), cacheDir: path.join(root, 'cache dir'), forkDir: path.join(root, 'fork clone') };
  writeFakeBabel(dirs.forkDir);
  writeFiles(dirs.sourceDir, files);
  return { ...dirs, input: { ...dirs, sha: SHA }, dir: path.join(dirs.cacheDir, 'builds', SHA) };
}

const leftIn = (cacheDir) => (existsSync(path.join(cacheDir, 'builds')) ? readdirSync(path.join(cacheDir, 'builds')) : []);

test('BUILD_VERSION is an x.y.z version', () => {
  assert.equal(BUILD_VERSION, '0.0.0');
});

test('buildDayjs: the public paths load by require from the built folder and give the default exports', async (t) => {
  const env = await setup(t);
  assert.deepEqual(await buildDayjs(env.input), { outcome: 'built', dir: env.dir, reason: null });
  const require = createRequire(path.join(env.dir, 'proof.cjs'));
  const dayjs = require('dayjs');
  assert.equal(dayjs(), 'fixed');
  assert.equal(require('dayjs/plugin/utc')(), 'utc fixed');
  assert.deepEqual(require('dayjs/locale/fr'), { name: 'fr' });
  assert.deepEqual(dayjs.locales, { fr: { name: 'fr' } }, 'the locale got the same dayjs');
  assert.ok(require.resolve('dayjs').startsWith(path.join(env.dir, 'node_modules', 'dayjs')));
  assert.equal(JSON.parse(readFileSync(path.join(env.dir, 'node_modules', 'dayjs', 'package.json'), 'utf8')).version, BUILD_VERSION);
});

test('buildDayjs: the build is a versionDir for run_repro, with expectedVersion BUILD_VERSION', async (t) => {
  const env = await setup(t);
  const { dir } = await buildDayjs(env.input);
  writeFiles(env.cacheDir, { 'proof.test.cjs': PROOF });
  const result = await runRepro({ testFile: path.join(env.cacheDir, 'proof.test.cjs'), versionDir: dir, expectedVersion: BUILD_VERSION });
  assert.deepEqual([result.outcome, result.reason], ['passed', 'all_passed']);
});

test('buildDayjs: only the finished build is in the cache, and the checkout is not written to', async (t) => {
  const env = await setup(t);
  const before = readdirSync(env.sourceDir, { recursive: true }).sort();
  await buildDayjs(env.input);
  assert.deepEqual(leftIn(env.cacheDir), [SHA]);
  assert.deepEqual(readdirSync(env.sourceDir, { recursive: true }).sort(), before);
  for (const [name, text] of Object.entries(SOURCES)) assert.equal(readFileSync(path.join(env.sourceDir, name), 'utf8'), text, name);
});

test('buildDayjs: a second build is cached and transforms nothing; another commit is built', async (t) => {
  const env = await setup(t);
  await buildDayjs(env.input);
  const transform = async () => { throw new Error('must not be called'); };
  assert.deepEqual(await buildDayjs({ ...env.input, transform }), { outcome: 'cached', dir: env.dir, reason: null });
  const other = await buildDayjs({ ...env.input, sha: shaOf(2) });
  assert.equal(other.outcome, 'built');
  assert.equal(other.dir, path.join(env.cacheDir, 'builds', shaOf(2)));
});

test('buildDayjs: transform gets each source file\'s code, and its result is what loads', async (t) => {
  const env = await setup(t, { 'src/index.js': 'the core', 'src/plugin/utc/index.js': 'the plugin' });
  const seen = [];
  const transform = async (code, filename) => {
    seen.push([code, path.basename(filename)]);
    return `exports.__esModule = true; exports.default = ${JSON.stringify(`built from ${code}`)};`;
  };
  assert.equal((await buildDayjs({ ...env.input, transform })).outcome, 'built');
  assert.deepEqual(seen.sort(), [['the core', 'index.js'], ['the plugin', 'index.js']]);
  const require = createRequire(path.join(env.dir, 'proof.cjs'));
  assert.equal(require('dayjs'), 'built from the core');
  assert.equal(require('dayjs/plugin/utc'), 'built from the plugin');
});

test('buildDayjs: no src/index.js is no_source, and nothing is cached', async (t) => {
  const env = await setup(t, { 'src/constant.js': SOURCES['src/constant.js'] });
  assert.deepEqual(await buildDayjs(env.input), { outcome: 'failed', dir: env.dir, reason: 'no_source' });
  assert.deepEqual(leftIn(env.cacheDir), []);
});

test('buildDayjs: a failing build gives the first line of the error, leaves nothing behind, and can be built later', async (t) => {
  const env = await setup(t, { ...SOURCES, 'src/plugin/utc/index.js': 'SYNTAX_ERROR' });
  const failed = await buildDayjs(env.input);
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.dir, env.dir);
  assert.match(failed.reason, /^build_failed:.*unexpected token$/);
  assert.deepEqual(leftIn(env.cacheDir), [], 'no half build and no temp folder');
  writeFiles(env.sourceDir, SOURCES);
  assert.equal((await buildDayjs(env.input)).outcome, 'built');
});

test('buildDayjs: the error in the reason is at most 200 characters', async (t) => {
  const env = await setup(t);
  const transform = async () => { throw new Error('x'.repeat(500)); };
  const { reason } = await buildDayjs({ ...env.input, transform });
  assert.equal(reason, `build_failed:${'x'.repeat(200)}`);
});

test('buildDayjs: a path that is not absolute or a bad sha is a TypeError', async (t) => {
  const env = await setup(t);
  for (const patch of [
    { sourceDir: 'relative' }, { cacheDir: 'relative' }, { forkDir: 'relative' }, { sourceDir: undefined },
    { sha: SHA.toUpperCase() }, { sha: SHA.slice(1) }, { sha: `${SHA}a` }, { sha: 'g'.repeat(40) }, { sha: undefined },
  ]) {
    await assert.rejects(async () => buildDayjs({ ...env.input, ...patch }), TypeError, JSON.stringify(patch));
  }
  assert.deepEqual(leftIn(env.cacheDir), []);
});
