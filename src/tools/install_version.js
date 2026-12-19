import { execFile as execFileCallback } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { NPM_PACKAGE, NPM_REGISTRY_URL } from './dayjs.js';
import { isVersion, sortVersions } from './versions.js';

const SIX_HOURS = 6 * 60 * 60 * 1000;
const NPM_ENV_KEYS = [
  'PATH', 'Path', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'TEMP', 'TMP',
  'npm_config_cache', 'npm_config_registry',
];

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Checks a registry document at the boundary and keeps only what we use. */
function parseRegistry(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new Error('npm registry: body is not an object');
  const latest = body['dist-tags']?.latest;
  if (!isVersion(latest)) throw new Error('npm registry: dist-tags.latest is missing or not a stable version');
  if (body.versions === null || typeof body.versions !== 'object') throw new Error('npm registry: versions is not an object');
  if (body.time === null || typeof body.time !== 'object') throw new Error('npm registry: time is not an object');
  const versions = sortVersions(Object.keys(body.versions));
  const time = {};
  for (const version of versions) {
    if (typeof body.time[version] === 'string') time[version] = body.time[version];
  }
  return { latest, versions, time };
}

/**
 * Reads the list of published dayjs versions from the npm registry, with a cache.
 * @param {object} input
 * @param {typeof fetch} input.fetch     Required.
 * @param {string} input.cacheDir        Cache file: `<cacheDir>/npm/dayjs.json` (folders created as needed).
 * @param {() => number} [input.now=Date.now]
 * @param {number} [input.maxAgeMs=21600000]  6 hours.
 * @returns {Promise<{ outcome: 'network'|'cache'|'stale_cache', fetchedAt: string, latest: string,
 *   versions: string[], time: Record<string, string> }>}
 *   versions: only stable 'x.y.z' versions (see versions.isVersion), ascending. time: publish ISO times for exactly
 *   those versions (registry keys such as 'created' and 'modified', and prerelease versions, are dropped).
 *   fetchedAt: ISO time of the network fetch that produced the data.
 * Rules:
 * - A cache file whose fetchedAt is less than maxAgeMs old (by now()) is returned as 'cache' and fetch is NOT called.
 * - Otherwise fetch('https://registry.npmjs.org/dayjs', { headers: { accept: 'application/json' } }) is called once.
 *   On an ok response with a valid body, the cache file is written and the result is 'network'.
 * - If fetch rejects or the response is not ok (e.g. 503) and a cache file exists (any age), it is returned as 'stale_cache'.
 * @throws {Error} (rejects) when fetch fails or is not ok and there is no cache; or the body is malformed: not an object,
 *   `dist-tags.latest` missing or not a stable version, `versions` not an object, `time` not an object.
 *   A malformed body never overwrites an existing cache file.
 */
export async function npmVersions(input) {
  const { fetch, cacheDir, now = Date.now, maxAgeMs = SIX_HOURS } = input ?? {};
  if (typeof fetch !== 'function') throw new TypeError('fetch is required');
  if (typeof cacheDir !== 'string' || cacheDir === '') throw new TypeError('cacheDir is required');
  const cacheFile = path.join(cacheDir, 'npm', `${NPM_PACKAGE}.json`);
  const cached = await readJson(cacheFile);
  const cacheUsable = cached && typeof cached.fetchedAt === 'string' && isVersion(cached.latest) && Array.isArray(cached.versions);
  if (cacheUsable && now() - new Date(cached.fetchedAt).getTime() < maxAgeMs) {
    return { outcome: 'cache', fetchedAt: cached.fetchedAt, latest: cached.latest, versions: cached.versions, time: cached.time };
  }
  let response;
  try {
    response = await fetch(NPM_REGISTRY_URL, { headers: { accept: 'application/json' } });
  } catch (error) {
    if (cacheUsable) return { outcome: 'stale_cache', ...pick(cached) };
    throw new Error(`npm registry unreachable: ${error.message}`, { cause: error });
  }
  if (!response.ok) {
    if (cacheUsable) return { outcome: 'stale_cache', ...pick(cached) };
    throw new Error(`npm registry responded ${response.status}`);
  }
  const parsed = parseRegistry(await response.json());
  const data = { fetchedAt: new Date(now()).toISOString(), ...parsed };
  await mkdir(path.dirname(cacheFile), { recursive: true });
  await writeFile(cacheFile, JSON.stringify(data), 'utf8');
  return { outcome: 'network', ...data };
}

function pick(cached) {
  return { fetchedAt: cached.fetchedAt, latest: cached.latest, versions: cached.versions, time: cached.time };
}

/**
 * Finds npm's JS entry point, so npm runs as `node npm-cli.js` without a shell.
 * @param {{ execPath?: string, env?: Record<string, string|undefined>, exists?: (p: string) => boolean }} [options]
 *   Defaults: process.execPath, process.env, fs.existsSync.
 * @returns {string} the first of these that exists:
 *   1. env.npm_execpath, only if it ends with 'npm-cli.js';
 *   2. path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
 *   3. path.join(path.dirname(execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js').
 * @throws {Error} when none exists.
 */
export function resolveNpmCli(options = {}) {
  const { execPath = process.execPath, env = process.env, exists = existsSync } = options;
  const candidates = [];
  if (typeof env.npm_execpath === 'string' && env.npm_execpath.endsWith('npm-cli.js')) candidates.push(env.npm_execpath);
  const nodeDir = path.dirname(execPath);
  candidates.push(path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  candidates.push(path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  const found = candidates.find((candidate) => exists(candidate));
  if (!found) throw new Error(`npm-cli.js not found; looked in: ${candidates.join(', ')}`);
  return found;
}

function lastLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1].slice(0, 300) : '';
}

/**
 * Installs one dayjs version into its own cached folder.
 * @param {object} input
 * @param {string} input.version   Must be versions.isVersion.
 * @param {string} input.cacheDir
 * @param {(file: string, args: string[], options: object) => Promise<{stdout: string, stderr: string}>} input.execFile
 *   Promise-style, like util.promisify(child_process.execFile): rejects with an Error that may carry stdout, stderr, code, killed.
 * @param {string} [input.npmCli]  Path of npm's JS entry point; defaults to resolveNpmCli().
 * @param {Record<string, string|undefined>} [input.env=process.env]
 * @param {number} [input.timeoutMs=120000]
 * @returns {Promise<{ outcome: 'installed'|'cached'|'not_found'|'install_failed', version: string, dir: string, reason: string }>}
 *   dir = path.join(cacheDir, 'dayjs', version); the package lives in `<dir>/node_modules/dayjs`.
 * Rules:
 * - 'cached', reason 'marker_ok', with NO execFile call, when `<dir>/.installed.json` is JSON { version } equal to the
 *   requested version AND `<dir>/node_modules/dayjs/package.json` has that same version.
 * - Otherwise dir is deleted (whatever it contained), recreated, and execFile is called exactly once with
 *   (process.execPath, [npmCli, 'install', 'dayjs@<version>', '--prefix', dir, '--no-save', '--no-package-lock',
 *   '--ignore-scripts', '--no-audit', '--no-fund'], { timeout: timeoutMs, windowsHide: true, env })
 *   where that env holds only those of these keys that are set in input.env: PATH, Path, SystemRoot, APPDATA,
 *   LOCALAPPDATA, USERPROFILE, HOME, TEMP, TMP, npm_config_cache, npm_config_registry (nothing else, e.g. no GITHUB_TOKEN).
 * - execFile resolves and `<dir>/node_modules/dayjs/package.json` has the requested version: the marker
 *   `<dir>/.installed.json` = { version } is written and the result is 'installed', reason 'ok'.
 *   A missing package.json gives 'install_failed' reason 'package_missing'; another version gives 'install_failed'
 *   reason 'version_mismatch'.
 * - execFile rejects: if its stderr or stdout contains 'E404' or 'ETARGET' → 'not_found', reason 'no_such_version';
 *   else if killed is true → 'install_failed', reason 'timeout'; else 'install_failed' with reason = the last non-empty
 *   line of stderr (trimmed, at most 300 characters) or, when stderr is empty, the error's message.
 * - No marker is written after any failure.
 * @throws {TypeError} (rejects, before touching the disk or calling execFile) when version is not isVersion
 *   (e.g. '--foo', 'latest', 'v1.8.28', '1.8').
 * @example await installVersion({ version: '1.8.28', cacheDir, execFile })  // first time → outcome 'installed'
 *   // second time → outcome 'cached', and execFile was called only once in total
 */
export async function installVersion(input) {
  const {
    version, cacheDir, execFile = promisify(execFileCallback), npmCli, env = process.env, timeoutMs = 120000,
  } = input ?? {};
  if (!isVersion(version)) throw new TypeError(`not a version: ${version}`);
  if (typeof cacheDir !== 'string' || cacheDir === '') throw new TypeError('cacheDir is required');
  const dir = path.join(cacheDir, NPM_PACKAGE, version);
  const markerFile = path.join(dir, '.installed.json');
  const packageFile = path.join(dir, 'node_modules', NPM_PACKAGE, 'package.json');
  const result = (outcome, reason) => ({ outcome, version, dir, reason });

  const marker = await readJson(markerFile);
  if (marker?.version === version && (await readJson(packageFile))?.version === version) {
    return result('cached', 'marker_ok');
  }

  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const childEnv = {};
  for (const key of NPM_ENV_KEYS) {
    if (env[key] !== undefined) childEnv[key] = env[key];
  }
  const args = [
    npmCli ?? resolveNpmCli(), 'install', `${NPM_PACKAGE}@${version}`, '--prefix', dir,
    '--no-save', '--no-package-lock', '--ignore-scripts', '--no-audit', '--no-fund',
  ];
  try {
    await execFile(process.execPath, args, { timeout: timeoutMs, windowsHide: true, env: childEnv });
  } catch (error) {
    const output = `${error.stderr ?? ''}\n${error.stdout ?? ''}`;
    if (/E404|ETARGET/.test(output)) return result('not_found', 'no_such_version');
    if (error.killed === true) return result('install_failed', 'timeout');
    return result('install_failed', lastLine(error.stderr) || String(error.message));
  }
  const installed = await readJson(packageFile);
  if (!installed) return result('install_failed', 'package_missing');
  if (installed.version !== version) return result('install_failed', 'version_mismatch');
  await writeFile(markerFile, JSON.stringify({ version }), 'utf8');
  return result('installed', 'ok');
}
