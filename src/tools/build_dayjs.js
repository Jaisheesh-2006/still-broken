import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { renameWithRetry } from './rename_retry.js';

/** The version a commit build claims: dayjs's own package.json says '0.0.0-development' between releases. */
export const BUILD_VERSION = '0.0.0';

const SHA = /^[0-9a-f]{40}$/;

/** The fork's own Babel (from its node_modules), turning one dayjs source file into CommonJS for this Node. */
function forkBabel(forkDir) {
  const req = createRequire(path.join(forkDir, 'package.json'));
  const babel = req('@babel/core');
  const preset = req.resolve('@babel/preset-env');
  return async (code, filename) => {
    const out = await babel.transformAsync(code, {
      filename, babelrc: false, configFile: false,
      presets: [[preset, { modules: 'commonjs', loose: true, targets: { node: 'current' } }]],
    });
    return out.code;
  };
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/** The path users require for one source file ('plugin/utc' for 'plugin/utc/index.js'), or null for an inner file. */
function publicName(relative) {
  if (relative === 'index.js') return 'index';
  const match = /^(plugin|locale)\/([^/]+?)(?:\/index)?\.js$/.exec(relative);
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * Builds one commit of dayjs from its source, so a proof can run on it as if it were a published version. The build is not
 * dayjs's own (no Rollup, no minifying): each file of src/ goes through the fork's Babel to CommonJS, and small files at the
 * package's public paths (dayjs, dayjs/plugin/<name>, dayjs/locale/<name>) export the default export, as the published
 * package does. That takes seconds instead of a minute; bisectCommit checks both ends of its range before trusting it.
 *
 * The result is `<cacheDir>/builds/<sha>/node_modules/dayjs/`, so `<cacheDir>/builds/<sha>` is a versionDir for run_repro with
 * expectedVersion BUILD_VERSION. A finished build is reused; it is written beside its place and renamed, so a crash never
 * leaves half a build that a rerun would use.
 * @param {object} input
 * @param {string} input.sourceDir  Absolute: a checkout of the commit (its src/ is read, nothing is written there).
 * @param {string} input.sha  The commit, 40 lower-case hex characters.
 * @param {string} input.cacheDir  Absolute.
 * @param {string} input.forkDir  Absolute: the fork clone whose node_modules has @babel/core and @babel/preset-env.
 * @param {(code: string, filename: string) => Promise<string>} [input.transform]  Default: the fork's Babel.
 * @returns {Promise<{ outcome: 'built'|'cached'|'failed', dir: string, reason: string|null }>}  Plain JSON. dir:
 *   `<cacheDir>/builds/<sha>` (absolute). reason for 'failed' (nothing is cached): 'no_source' when sourceDir has no
 *   src/index.js, or 'build_failed:<first line of the error, at most 200 characters>'.
 * @throws {TypeError} for a path that is not absolute or a bad sha.
 * @example await buildDayjs({ sourceDir: 'C:\\wt\\issue-1272', sha, cacheDir, forkDir })
 *   // → { outcome: 'built', dir: 'C:\\r\\.cache\\builds\\<sha>', reason: null }; again → { outcome: 'cached', ... }
 */
export async function buildDayjs(input) {
  const { sourceDir, sha, cacheDir, forkDir, transform } = input ?? {};
  for (const [name, value] of [['sourceDir', sourceDir], ['cacheDir', cacheDir], ['forkDir', forkDir]]) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw new TypeError(`${name} must be an absolute path`);
  }
  if (typeof sha !== 'string' || !SHA.test(sha)) throw new TypeError('sha must be 40 lower-case hex characters');
  const dir = path.join(cacheDir, 'builds', sha);
  if (await exists(dir)) return { outcome: 'cached', dir, reason: null };
  const src = path.join(sourceDir, 'src');
  if (!await exists(path.join(src, 'index.js'))) return { outcome: 'failed', dir, reason: 'no_source' };
  const temp = `${dir}.${process.pid}.tmp`;
  const target = path.join(temp, 'node_modules', 'dayjs');
  try {
    await rm(temp, { recursive: true, force: true });
    const compile = transform ?? forkBabel(forkDir);
    const files = (await readdir(src, { recursive: true })).map((f) => f.split(path.sep).join('/')).filter((f) => f.endsWith('.js'));
    for (const relative of files) {
      const code = await compile(await readFile(path.join(src, relative), 'utf8'), path.join(src, relative));
      const out = path.join(target, 'src', relative);
      await mkdir(path.dirname(out), { recursive: true });
      await writeFile(out, code, 'utf8');
      const name = publicName(relative);
      if (name === null) continue;
      const wrapper = path.join(target, `${name}.js`);
      await mkdir(path.dirname(wrapper), { recursive: true });
      await writeFile(wrapper, `module.exports = require('${name === 'index' ? '.' : '..'}/src/${relative}').default;\n`, 'utf8');
    }
    await writeFile(path.join(target, 'package.json'), `${JSON.stringify({ name: 'dayjs', version: BUILD_VERSION, main: 'index.js', commit: sha }, null, 2)}\n`, 'utf8');
    await renameWithRetry(temp, dir);
    return { outcome: 'built', dir, reason: null };
  } catch (error) {
    return { outcome: 'failed', dir, reason: `build_failed:${String(error.message).split(/\r?\n/)[0].slice(0, 200)}` };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
