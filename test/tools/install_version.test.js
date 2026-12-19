import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { npmVersions, installVersion, resolveNpmCli } from '../../src/tools/install_version.js';

const registry = JSON.parse(
  await fs.readFile(new URL('../fixtures/install_version/registry-dayjs.json', import.meta.url), 'utf8'),
);

const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-19T00:00:00.000Z');

/** Runs fn with a fresh temp folder whose name contains spaces, then removes it. */
async function withTmp(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'still broken install '));
  try {
    return await fn(path.join(root, 'cache dir'));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => structuredClone(body),
    text: async () => JSON.stringify(body),
  };
}

/** A fake fetch that records its calls. `reply` is a function returning a response or throwing. */
function makeFetch(reply) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({ url, options });
    return reply(calls.length);
  };
  fn.calls = calls;
  return fn;
}

const okFetch = () => makeFetch(() => jsonResponse(registry));

function mutated(change) {
  const body = structuredClone(registry);
  change(body);
  return body;
}

const cacheFile = (cacheDir) => path.join(cacheDir, 'npm', 'dayjs.json');

// ---------------------------------------------------------------------------
// npmVersions
// ---------------------------------------------------------------------------

test('npmVersions fetches the registry once and returns only stable versions, ascending', async () => {
  await withTmp(async (cacheDir) => {
    const fetch = okFetch();
    const result = await npmVersions({ fetch, cacheDir, now: () => T0 });
    assert.equal(result.outcome, 'network');
    assert.equal(result.latest, '1.10.0');
    assert.deepEqual(result.versions, ['1.8.28', '1.9.0', '1.10.0']);
    assert.deepEqual(result.time, {
      '1.8.28': '2020-06-01T00:00:00.000Z',
      '1.9.0': '2020-07-01T00:00:00.000Z',
      '1.10.0': '2020-10-01T00:00:00.000Z',
    });
    assert.equal(Date.parse(result.fetchedAt), T0);
    assert.equal(fetch.calls.length, 1);
  });
});

test('npmVersions asks the npm registry for dayjs as JSON', async () => {
  await withTmp(async (cacheDir) => {
    const fetch = okFetch();
    await npmVersions({ fetch, cacheDir, now: () => T0 });
    assert.equal(fetch.calls[0].url, 'https://registry.npmjs.org/dayjs');
    assert.deepEqual(fetch.calls[0].options, { headers: { accept: 'application/json' } });
  });
});

test('npmVersions drops created, modified and prerelease entries from time', async () => {
  await withTmp(async (cacheDir) => {
    const result = await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    assert.deepEqual(Object.keys(result.time).sort(), [...result.versions].sort());
    assert.ok(!('created' in result.time));
    assert.ok(!('modified' in result.time));
    assert.ok(!('1.9.0-beta.1' in result.time));
    assert.ok(!result.versions.includes('1.10.0-rc.1'));
  });
});

test('npmVersions writes the cache file under <cacheDir>/npm/dayjs.json, creating folders', async () => {
  await withTmp(async (cacheDir) => {
    assert.equal(existsSync(cacheDir), false);
    await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    assert.equal(existsSync(cacheFile(cacheDir)), true);
  });
});

test('npmVersions uses the real clock when now is not given', async () => {
  await withTmp(async (cacheDir) => {
    const before = Date.now();
    const result = await npmVersions({ fetch: okFetch(), cacheDir });
    const after = Date.now();
    const fetchedAt = Date.parse(result.fetchedAt);
    assert.ok(fetchedAt >= before && fetchedAt <= after);
  });
});

test('npmVersions returns a fresh cache without calling fetch', async () => {
  await withTmp(async (cacheDir) => {
    const first = await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    const fetch = makeFetch(() => {
      throw new Error('fetch must not be called');
    });
    const second = await npmVersions({ fetch, cacheDir, now: () => T0 + HOUR });
    assert.equal(fetch.calls.length, 0);
    assert.equal(second.outcome, 'cache');
    assert.deepEqual({ ...second, outcome: 'network' }, first);
    assert.equal(second.fetchedAt, first.fetchedAt);
  });
});

test('npmVersions treats a cache just under the default 6 hours as fresh, and exactly 6 hours as stale', async () => {
  await withTmp(async (cacheDir) => {
    await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });

    const fresh = okFetch();
    const justUnder = await npmVersions({ fetch: fresh, cacheDir, now: () => T0 + 6 * HOUR - 1 });
    assert.equal(justUnder.outcome, 'cache');
    assert.equal(fresh.calls.length, 0);

    const refetch = okFetch();
    const exactly = await npmVersions({ fetch: refetch, cacheDir, now: () => T0 + 6 * HOUR });
    assert.equal(exactly.outcome, 'network');
    assert.equal(refetch.calls.length, 1);
  });
});

test('npmVersions refreshes an old cache from the network and rewrites the cache', async () => {
  await withTmp(async (cacheDir) => {
    await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    const newer = mutated((b) => {
      b['dist-tags'].latest = '1.11.0';
      b.versions['1.11.0'] = { version: '1.11.0' };
      b.time['1.11.0'] = '2020-12-01T00:00:00.000Z';
    });
    const later = T0 + 7 * HOUR;
    const second = await npmVersions({
      fetch: makeFetch(() => jsonResponse(newer)),
      cacheDir,
      now: () => later,
    });
    assert.equal(second.outcome, 'network');
    assert.equal(second.latest, '1.11.0');
    assert.deepEqual(second.versions, ['1.8.28', '1.9.0', '1.10.0', '1.11.0']);
    assert.equal(Date.parse(second.fetchedAt), later);

    // The rewritten cache serves the next call.
    const fetch = okFetch();
    const third = await npmVersions({ fetch, cacheDir, now: () => later + HOUR });
    assert.equal(third.outcome, 'cache');
    assert.equal(third.latest, '1.11.0');
    assert.equal(fetch.calls.length, 0);
  });
});

test('npmVersions honours a custom maxAgeMs', async () => {
  await withTmp(async (cacheDir) => {
    await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });

    const stillFresh = okFetch();
    const a = await npmVersions({ fetch: stillFresh, cacheDir, now: () => T0 + 5 * HOUR, maxAgeMs: 10 * HOUR });
    assert.equal(a.outcome, 'cache');
    assert.equal(stillFresh.calls.length, 0);

    const expired = okFetch();
    const b = await npmVersions({ fetch: expired, cacheDir, now: () => T0 + 2000, maxAgeMs: 1000 });
    assert.equal(b.outcome, 'network');
    assert.equal(expired.calls.length, 1);
  });
});

test('npmVersions with maxAgeMs 0 always fetches', async () => {
  await withTmp(async (cacheDir) => {
    await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    const fetch = okFetch();
    const result = await npmVersions({ fetch, cacheDir, now: () => T0, maxAgeMs: 0 });
    assert.equal(result.outcome, 'network');
    assert.equal(fetch.calls.length, 1);
  });
});

test('npmVersions returns the stale cache when fetch rejects', async () => {
  await withTmp(async (cacheDir) => {
    const first = await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    const fetch = makeFetch(() => {
      throw new Error('getaddrinfo ENOTFOUND registry.npmjs.org');
    });
    const result = await npmVersions({ fetch, cacheDir, now: () => T0 + 100 * HOUR });
    assert.equal(fetch.calls.length, 1);
    assert.equal(result.outcome, 'stale_cache');
    assert.deepEqual({ ...result, outcome: 'network' }, first);
    assert.equal(result.fetchedAt, first.fetchedAt);
  });
});

test('npmVersions returns the stale cache when the registry answers 503', async () => {
  await withTmp(async (cacheDir) => {
    const first = await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
    const fetch = makeFetch(() => jsonResponse({ error: 'unavailable' }, { ok: false, status: 503 }));
    const result = await npmVersions({ fetch, cacheDir, now: () => T0 + 100 * HOUR });
    assert.equal(fetch.calls.length, 1);
    assert.equal(result.outcome, 'stale_cache');
    assert.deepEqual(result.versions, first.versions);
    assert.equal(result.latest, first.latest);
  });
});

test('npmVersions rejects when fetch rejects and there is no cache', async () => {
  await withTmp(async (cacheDir) => {
    const fetch = makeFetch(() => {
      throw new Error('offline');
    });
    await assert.rejects(npmVersions({ fetch, cacheDir, now: () => T0 }), Error);
    assert.equal(fetch.calls.length, 1);
  });
});

test('npmVersions rejects on a non-ok response when there is no cache', async () => {
  await withTmp(async (cacheDir) => {
    const fetch = makeFetch(() => jsonResponse({ error: 'unavailable' }, { ok: false, status: 503 }));
    await assert.rejects(npmVersions({ fetch, cacheDir, now: () => T0 }), Error);
    assert.equal(existsSync(cacheFile(cacheDir)), false);
  });
});

const malformedBodies = {
  'a null body': () => null,
  'a string body': () => 'not json object',
  'a number body': () => 42,
  'a missing dist-tags': () => mutated((b) => delete b['dist-tags']),
  'a dist-tags without latest': () => mutated((b) => delete b['dist-tags'].latest),
  'a latest that is a tag name': () => mutated((b) => (b['dist-tags'].latest = 'next')),
  'a latest that is a prerelease': () => mutated((b) => (b['dist-tags'].latest = '2.0.0-beta.1')),
  'a latest with a v prefix': () => mutated((b) => (b['dist-tags'].latest = 'v1.10.0')),
  'a latest that is not a string': () => mutated((b) => (b['dist-tags'].latest = 110)),
  'a missing versions': () => mutated((b) => delete b.versions),
  'a versions that is a string': () => mutated((b) => (b.versions = 'many')),
  'a versions that is null': () => mutated((b) => (b.versions = null)),
  'a missing time': () => mutated((b) => delete b.time),
  'a time that is a string': () => mutated((b) => (b.time = '2020-01-01')),
  'a time that is null': () => mutated((b) => (b.time = null)),
};

for (const [label, makeBody] of Object.entries(malformedBodies)) {
  test(`npmVersions rejects ${label} and writes no cache`, async () => {
    await withTmp(async (cacheDir) => {
      const fetch = makeFetch(() => jsonResponse(makeBody()));
      await assert.rejects(npmVersions({ fetch, cacheDir, now: () => T0 }), Error);
      assert.equal(existsSync(cacheFile(cacheDir)), false);
    });
  });

  test(`npmVersions rejects ${label} and keeps an existing cache file untouched`, async () => {
    await withTmp(async (cacheDir) => {
      await npmVersions({ fetch: okFetch(), cacheDir, now: () => T0 });
      const before = await fs.readFile(cacheFile(cacheDir));
      const fetch = makeFetch(() => jsonResponse(makeBody()));
      await assert.rejects(npmVersions({ fetch, cacheDir, now: () => T0 + 100 * HOUR }), Error);
      assert.equal(fetch.calls.length, 1);
      const after = await fs.readFile(cacheFile(cacheDir));
      assert.deepEqual(after, before);
    });
  });
}

// ---------------------------------------------------------------------------
// installVersion
// ---------------------------------------------------------------------------

const FAKE_NPM_CLI = path.join(os.tmpdir(), 'fake npm folder', 'npm-cli.js');

const ENV_KEYS = [
  'PATH',
  'Path',
  'SystemRoot',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'HOME',
  'TEMP',
  'TMP',
  'npm_config_cache',
  'npm_config_registry',
];

/**
 * A fake promisified execFile. It records calls and, like npm would, creates
 * <prefix>/node_modules/dayjs/package.json. `behaviour(call)` may return:
 *   undefined          -> install the requested version
 *   { version }        -> write that version instead
 *   { skipPackage }    -> write nothing
 *   { reject: error }  -> reject with that error
 */
function makeExec(behaviour = () => undefined) {
  const calls = [];
  const fn = async (file, args, options) => {
    const prefix = args[args.indexOf('--prefix') + 1];
    const call = {
      file,
      args,
      options,
      dirExisted: existsSync(prefix),
      leftovers: existsSync(prefix) ? await fs.readdir(prefix) : null,
    };
    calls.push(call);
    const action = behaviour(call) ?? {};
    if (action.reject) throw action.reject;
    if (!action.skipPackage) {
      const requested = args.find((a) => a.startsWith('dayjs@')).slice('dayjs@'.length);
      const pkgDir = path.join(prefix, 'node_modules', 'dayjs');
      await fs.mkdir(pkgDir, { recursive: true });
      await fs.writeFile(
        path.join(pkgDir, 'package.json'),
        JSON.stringify({ name: 'dayjs', version: action.version ?? requested }),
      );
    }
    return { stdout: 'added 1 package', stderr: '' };
  };
  fn.calls = calls;
  return fn;
}

function npmError(message, extra = {}) {
  return Object.assign(new Error(message), extra);
}

const dirOf = (cacheDir, version) => path.join(cacheDir, 'dayjs', version);
const markerOf = (cacheDir, version) => path.join(dirOf(cacheDir, version), '.installed.json');
const pkgJsonOf = (cacheDir, version) =>
  path.join(dirOf(cacheDir, version), 'node_modules', 'dayjs', 'package.json');

test('installVersion installs a version the first time and runs npm with exact arguments', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    const env = { PATH: '/bin', HOME: '/home/x', GITHUB_TOKEN: 'secret' };
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env });
    const dir = dirOf(cacheDir, '1.8.28');
    assert.deepEqual(result, { outcome: 'installed', version: '1.8.28', dir, reason: 'ok' });
    assert.equal(execFile.calls.length, 1);
    const [call] = execFile.calls;
    assert.equal(call.file, process.execPath);
    assert.deepEqual(call.args, [
      FAKE_NPM_CLI,
      'install',
      'dayjs@1.8.28',
      '--prefix',
      dir,
      '--no-save',
      '--no-package-lock',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
    ]);
    assert.deepEqual(call.options, {
      timeout: 120000,
      windowsHide: true,
      env: { PATH: '/bin', HOME: '/home/x' },
    });
  });
});

test('installVersion writes the marker and the package is under <dir>/node_modules/dayjs', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    const marker = JSON.parse(await fs.readFile(markerOf(cacheDir, '1.8.28'), 'utf8'));
    assert.deepEqual(marker, { version: '1.8.28' });
    assert.equal(existsSync(pkgJsonOf(cacheDir, '1.8.28')), true);
  });
});

test('installVersion runs a second time as cached with no new execFile call', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    const input = { version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} };
    const first = await installVersion(input);
    const second = await installVersion(input);
    assert.equal(first.outcome, 'installed');
    assert.deepEqual(second, {
      outcome: 'cached',
      version: '1.8.28',
      dir: dirOf(cacheDir, '1.8.28'),
      reason: 'marker_ok',
    });
    assert.equal(execFile.calls.length, 1);
  });
});

test('installVersion keeps each version in its own folder', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    const base = { cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} };
    const a = await installVersion({ ...base, version: '1.8.28' });
    const b = await installVersion({ ...base, version: '1.9.0' });
    assert.equal(a.outcome, 'installed');
    assert.equal(b.outcome, 'installed');
    assert.notEqual(a.dir, b.dir);
    assert.equal(execFile.calls.length, 2);
    assert.equal((await installVersion({ ...base, version: '1.8.28' })).outcome, 'cached');
    assert.equal((await installVersion({ ...base, version: '1.9.0' })).outcome, 'cached');
    assert.equal(execFile.calls.length, 2);
  });
});

test('installVersion passes only the allowed environment variables, and only those that are set', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    const full = {};
    for (const key of ENV_KEYS) full[key] = `value of ${key}`;
    const env = {
      ...full,
      GITHUB_TOKEN: 'ghp_secret',
      NODE_OPTIONS: '--inspect',
      OPENAI_API_KEY: 'sk-secret',
      npm_config_userconfig: '/x/.npmrc',
    };
    await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env });
    assert.deepEqual(execFile.calls[0].options.env, full);
  });
});

test('installVersion leaves out allowed keys that are not set in env', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    const env = { PATH: '/bin', HOME: undefined, TEMP: '/tmp' };
    await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env });
    const passed = execFile.calls[0].options.env;
    assert.equal(passed.PATH, '/bin');
    assert.equal(passed.TEMP, '/tmp');
    assert.equal('HOME' in passed, false);
    assert.deepEqual(Object.keys(passed).sort(), ['PATH', 'TEMP']);
  });
});

test('installVersion defaults env to process.env but still filters it', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    process.env.STILL_BROKEN_TEST_SECRET = 'do-not-leak';
    try {
      await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI });
    } finally {
      delete process.env.STILL_BROKEN_TEST_SECRET;
    }
    const passed = execFile.calls[0].options.env;
    assert.equal('STILL_BROKEN_TEST_SECRET' in passed, false);
    for (const key of Object.keys(passed)) {
      assert.ok(ENV_KEYS.includes(key), `unexpected key ${key}`);
      assert.equal(passed[key], process.env[key]);
    }
    if (process.env.PATH !== undefined) assert.equal(passed.PATH, process.env.PATH);
  });
});

test('installVersion passes a custom timeoutMs to execFile', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    await installVersion({
      version: '1.8.28',
      cacheDir,
      execFile,
      npmCli: FAKE_NPM_CLI,
      env: {},
      timeoutMs: 5000,
    });
    assert.equal(execFile.calls[0].options.timeout, 5000);
    assert.equal(execFile.calls[0].options.windowsHide, true);
  });
});

test('installVersion defaults npmCli to resolveNpmCli() when it can be found', async (t) => {
  let expected;
  try {
    expected = resolveNpmCli();
  } catch {
    t.skip('npm-cli.js not found on this machine');
    return;
  }
  await withTmp(async (cacheDir) => {
    const execFile = makeExec();
    await installVersion({ version: '1.8.28', cacheDir, execFile, env: process.env });
    assert.equal(path.basename(execFile.calls[0].args[0]), 'npm-cli.js');
    assert.equal(path.basename(expected), 'npm-cli.js');
  });
});

test('installVersion deletes and recreates a leftover folder before installing', async () => {
  await withTmp(async (cacheDir) => {
    const dir = dirOf(cacheDir, '1.8.28');
    await fs.mkdir(path.join(dir, 'node_modules', 'junk'), { recursive: true });
    await fs.writeFile(path.join(dir, 'leftover.txt'), 'old');
    await fs.writeFile(path.join(dir, 'node_modules', 'junk', 'a.js'), 'old');

    const execFile = makeExec();
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'installed');
    assert.equal(execFile.calls.length, 1);
    assert.equal(execFile.calls[0].dirExisted, true, 'dir is recreated before npm runs');
    assert.deepEqual(execFile.calls[0].leftovers, [], 'dir is empty when npm runs');
    assert.equal(existsSync(path.join(dir, 'leftover.txt')), false);
    assert.equal(existsSync(path.join(dir, 'node_modules', 'junk')), false);
  });
});

async function seedInstalled(cacheDir, version, { marker, pkg }) {
  const dir = dirOf(cacheDir, version);
  await fs.mkdir(path.join(dir, 'node_modules', 'dayjs'), { recursive: true });
  if (marker !== undefined) await fs.writeFile(path.join(dir, '.installed.json'), marker);
  if (pkg !== undefined) await fs.writeFile(path.join(dir, 'node_modules', 'dayjs', 'package.json'), pkg);
  await fs.writeFile(path.join(dir, 'leftover.txt'), 'old');
}

const brokenCaches = {
  'the marker is missing': { pkg: JSON.stringify({ version: '1.8.28' }) },
  'the marker is not JSON': { marker: 'not json {', pkg: JSON.stringify({ version: '1.8.28' }) },
  'the marker names another version': {
    marker: JSON.stringify({ version: '1.8.27' }),
    pkg: JSON.stringify({ version: '1.8.28' }),
  },
  'the marker has no version': { marker: JSON.stringify({}), pkg: JSON.stringify({ version: '1.8.28' }) },
  'the package.json is missing': { marker: JSON.stringify({ version: '1.8.28' }) },
  'the package.json has another version': {
    marker: JSON.stringify({ version: '1.8.28' }),
    pkg: JSON.stringify({ version: '1.8.27' }),
  },
};

for (const [label, seed] of Object.entries(brokenCaches)) {
  test(`installVersion reinstalls when ${label}`, async () => {
    await withTmp(async (cacheDir) => {
      await seedInstalled(cacheDir, '1.8.28', seed);
      const execFile = makeExec();
      const result = await installVersion({
        version: '1.8.28',
        cacheDir,
        execFile,
        npmCli: FAKE_NPM_CLI,
        env: {},
      });
      assert.equal(result.outcome, 'installed');
      assert.equal(result.reason, 'ok');
      assert.equal(execFile.calls.length, 1);
      assert.deepEqual(execFile.calls[0].leftovers, []);
      assert.deepEqual(JSON.parse(await fs.readFile(markerOf(cacheDir, '1.8.28'), 'utf8')), {
        version: '1.8.28',
      });
    });
  });
}

test('installVersion reports install_failed package_missing when npm succeeds but installs nothing', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec(() => ({ skipPackage: true }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.deepEqual(result, {
      outcome: 'install_failed',
      version: '1.8.28',
      dir: dirOf(cacheDir, '1.8.28'),
      reason: 'package_missing',
    });
    assert.equal(existsSync(markerOf(cacheDir, '1.8.28')), false);
  });
});

test('installVersion reports install_failed version_mismatch when another version was installed', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec(() => ({ version: '1.9.0' }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.deepEqual(result, {
      outcome: 'install_failed',
      version: '1.8.28',
      dir: dirOf(cacheDir, '1.8.28'),
      reason: 'version_mismatch',
    });
    assert.equal(existsSync(markerOf(cacheDir, '1.8.28')), false);
  });
});

test('installVersion reports not_found when npm prints E404 on stderr', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('Command failed', {
      code: 1,
      stdout: '',
      stderr: 'npm error code E404\nnpm error 404 No match found for version 9.9.9\n',
    });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '9.9.9', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.deepEqual(result, {
      outcome: 'not_found',
      version: '9.9.9',
      dir: dirOf(cacheDir, '9.9.9'),
      reason: 'no_such_version',
    });
    assert.equal(existsSync(markerOf(cacheDir, '9.9.9')), false);
  });
});

test('installVersion reports not_found when npm prints ETARGET on stderr', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('Command failed', {
      code: 1,
      stdout: '',
      stderr: 'npm ERR! code ETARGET\nnpm ERR! notarget No matching version found for dayjs@9.9.9.\n',
    });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '9.9.9', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'not_found');
    assert.equal(result.reason, 'no_such_version');
  });
});

test('installVersion reports not_found when E404 or ETARGET appears only on stdout', async () => {
  for (const code of ['E404', 'ETARGET']) {
    await withTmp(async (cacheDir) => {
      const error = npmError('Command failed', { code: 1, stdout: `npm ERR! code ${code}`, stderr: '' });
      const execFile = makeExec(() => ({ reject: error }));
      const result = await installVersion({ version: '9.9.9', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
      assert.equal(result.outcome, 'not_found', code);
      assert.equal(result.reason, 'no_such_version', code);
    });
  }
});

test('installVersion reports not_found even when the process was also killed', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('Command failed', { killed: true, stderr: 'npm error code E404' });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '9.9.9', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'not_found');
  });
});

test('installVersion reports install_failed timeout when the process was killed', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('Command failed: node npm-cli.js install', {
      killed: true,
      code: null,
      stdout: '',
      stderr: 'npm info using npm@10\n',
    });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.deepEqual(result, {
      outcome: 'install_failed',
      version: '1.8.28',
      dir: dirOf(cacheDir, '1.8.28'),
      reason: 'timeout',
    });
    assert.equal(existsSync(markerOf(cacheDir, '1.8.28')), false);
  });
});

test('installVersion uses the last non-empty stderr line, trimmed, as the failure reason', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('Command failed', {
      code: 1,
      killed: false,
      stdout: 'some output',
      stderr: 'npm error first line\nnpm error EACCES permission denied   \n\n   \n',
    });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'install_failed');
    assert.equal(result.reason, 'npm error EACCES permission denied');
    assert.equal(existsSync(markerOf(cacheDir, '1.8.28')), false);
  });
});

test('installVersion handles Windows line endings in stderr', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('Command failed', { code: 1, stderr: 'first\r\nlast line here\r\n\r\n' });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'install_failed');
    assert.equal(result.reason, 'last line here');
  });
});

test('installVersion limits a long failure reason to 300 characters', async () => {
  await withTmp(async (cacheDir) => {
    const longLine = `npm error ${'x'.repeat(600)}`;
    const error = npmError('Command failed', { code: 1, stderr: `short\n${longLine}\n` });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'install_failed');
    assert.ok(result.reason.length > 0);
    assert.ok(result.reason.length <= 300, `reason has ${result.reason.length} characters`);
    assert.ok(longLine.includes(result.reason), 'reason is a piece of the last line');
    assert.notEqual(result.reason, 'short');
  });
});

test('installVersion falls back to the error message when stderr is empty', async () => {
  await withTmp(async (cacheDir) => {
    const error = npmError('spawn EPERM', { code: 'EPERM', stdout: '', stderr: '' });
    const execFile = makeExec(() => ({ reject: error }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'install_failed');
    assert.equal(result.reason, 'spawn EPERM');
  });
});

test('installVersion falls back to the error message when the error has no stderr at all', async () => {
  await withTmp(async (cacheDir) => {
    const execFile = makeExec(() => ({ reject: new Error('something odd happened') }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'install_failed');
    assert.equal(result.reason, 'something odd happened');
  });
});

test('installVersion tries again after a failure and can then succeed', async () => {
  await withTmp(async (cacheDir) => {
    let attempt = 0;
    const execFile = makeExec(() => {
      attempt += 1;
      return attempt === 1 ? { reject: npmError('boom', { stderr: 'npm error network down' }) } : undefined;
    });
    const input = { version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} };
    const first = await installVersion(input);
    const second = await installVersion(input);
    const third = await installVersion(input);
    assert.equal(first.outcome, 'install_failed');
    assert.equal(second.outcome, 'installed');
    assert.equal(third.outcome, 'cached');
    assert.equal(execFile.calls.length, 2);
  });
});

test('installVersion removes a stale marker when the reinstall fails', async () => {
  await withTmp(async (cacheDir) => {
    await seedInstalled(cacheDir, '1.8.28', {
      marker: JSON.stringify({ version: '1.8.28' }),
      pkg: JSON.stringify({ version: '1.8.27' }),
    });
    const execFile = makeExec(() => ({ reject: npmError('boom', { stderr: 'npm error nope' }) }));
    const result = await installVersion({ version: '1.8.28', cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} });
    assert.equal(result.outcome, 'install_failed');
    assert.equal(existsSync(markerOf(cacheDir, '1.8.28')), false);
  });
});

for (const bad of ['--foo', 'latest', 'v1.8.28', '1.8', '1.8.28-beta.1', '', undefined, 1.8, null]) {
  test(`installVersion rejects with TypeError for version ${JSON.stringify(bad)} before touching disk or npm`, async () => {
    await withTmp(async (cacheDir) => {
      const execFile = makeExec();
      await assert.rejects(
        installVersion({ version: bad, cacheDir, execFile, npmCli: FAKE_NPM_CLI, env: {} }),
        TypeError,
      );
      assert.equal(execFile.calls.length, 0);
      assert.equal(existsSync(cacheDir), false);
    });
  });
}

// ---------------------------------------------------------------------------
// resolveNpmCli
// ---------------------------------------------------------------------------

const execPath = path.join(os.tmpdir(), 'node install', 'bin', 'node.exe');
const execDir = path.dirname(execPath);
const bundled = path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
const unixLayout = path.join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
const fromEnv = path.join(os.tmpdir(), 'somewhere else', 'npm', 'bin', 'npm-cli.js');

const existing = (...paths) => {
  const set = new Set(paths);
  return (p) => set.has(p);
};

test('resolveNpmCli prefers npm_execpath when it ends with npm-cli.js and exists', () => {
  const result = resolveNpmCli({
    execPath,
    env: { npm_execpath: fromEnv },
    exists: existing(fromEnv, bundled, unixLayout),
  });
  assert.equal(result, fromEnv);
});

test('resolveNpmCli ignores npm_execpath when it does not end with npm-cli.js', () => {
  const yarn = path.join(os.tmpdir(), 'yarn', 'bin', 'yarn.js');
  const result = resolveNpmCli({
    execPath,
    env: { npm_execpath: yarn },
    exists: existing(yarn, bundled),
  });
  assert.equal(result, bundled);
});

test('resolveNpmCli ignores npm_execpath when the file does not exist', () => {
  const result = resolveNpmCli({
    execPath,
    env: { npm_execpath: fromEnv },
    exists: existing(bundled),
  });
  assert.equal(result, bundled);
});

test('resolveNpmCli uses the npm bundled next to node when npm_execpath is not set', () => {
  const result = resolveNpmCli({ execPath, env: {}, exists: existing(bundled) });
  assert.equal(result, bundled);
});

test('resolveNpmCli prefers the bundled layout over the lib/node_modules layout', () => {
  const result = resolveNpmCli({ execPath, env: {}, exists: existing(bundled, unixLayout) });
  assert.equal(result, bundled);
});

test('resolveNpmCli falls back to ../lib/node_modules/npm/bin/npm-cli.js', () => {
  const result = resolveNpmCli({ execPath, env: {}, exists: existing(unixLayout) });
  assert.equal(result, unixLayout);
});

test('resolveNpmCli falls back from a bad npm_execpath all the way to the lib layout', () => {
  const result = resolveNpmCli({
    execPath,
    env: { npm_execpath: path.join('x', 'pnpm.cjs') },
    exists: existing(unixLayout),
  });
  assert.equal(result, unixLayout);
});

test('resolveNpmCli throws an Error when nothing exists', () => {
  assert.throws(() => resolveNpmCli({ execPath, env: {}, exists: () => false }), Error);
  assert.throws(
    () => resolveNpmCli({ execPath, env: { npm_execpath: fromEnv }, exists: () => false }),
    Error,
  );
});

test('resolveNpmCli returns a string path', () => {
  const result = resolveNpmCli({ execPath, env: {}, exists: (p) => p === bundled });
  assert.equal(typeof result, 'string');
});
