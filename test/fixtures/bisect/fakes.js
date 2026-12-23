// Shared fakes for the bisect tests (build, bisect_commit, bisect pass). Written from the contracts only.
// makeRepo is a git in memory: a line of commits with two release tags, whose `bisect run` starts the real runBisectStep.
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runBisectStep, testCommit } from '../../../src/tools/bisect_commit.js';

/** A temp folder whose name holds spaces, removed after the test. */
export async function tempDir(t, prefix = 'still broken bisect ') {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

/** Writes files ({ 'src/index.js': text }) under dir. */
export function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** The n-th fake commit hash. */
export const shaOf = (n) => (n + 0xa0).toString(16).padStart(2, '0').repeat(20);

export const PROOF = "const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst dayjs = require('dayjs');\ntest('fixed', () => { assert.equal(dayjs(), 'fixed'); });\n";

/** The saved outcomes of a progress file, {} when there is none. */
export async function savedIn(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8')).saved;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

/**
 * A fake @babel/core and @babel/preset-env in `forkDir`. It turns the few ES module forms the fixtures use into CommonJS and
 * throws on a file holding SYNTAX_ERROR. Every way to call Babel is there, because the contract does not name one.
 */
export function writeFakeBabel(forkDir) {
  writeFiles(path.join(forkDir, 'node_modules', '@babel'), {
    'core/package.json': JSON.stringify({ name: '@babel/core', version: '7.0.0', main: 'index.js' }),
    'core/index.js': [
      "const fs = require('fs');",
      'function convert(code) {',
      "  if (code.includes('SYNTAX_ERROR')) throw new SyntaxError('unexpected token\\nsecond line');",
      '  const body = code',
      "    .replace(/^import (\\w+) from '([^']+)';?$/gm, \"const $1 = (m => (m && m.__esModule ? m.default : m))(require('$2'));\")",
      "    .replace(/^export default /gm, 'exports.default = ');",
      "  return { code: \"'use strict';\\nObject.defineProperty(exports, '__esModule', { value: true });\\n\" + body };",
      '}',
      'const last = (args) => args[args.length - 1];',
      'exports.transformSync = (code) => convert(code);',
      'exports.transformAsync = async (code) => convert(code);',
      'exports.transformFileSync = (file) => convert(fs.readFileSync(file, "utf8"));',
      'exports.transformFileAsync = async (file) => convert(fs.readFileSync(file, "utf8"));',
      'exports.transform = (code, ...rest) => {',
      "  if (typeof last(rest) !== 'function') return convert(code);",
      '  let out; try { out = convert(code); } catch (error) { return last(rest)(error); }',
      '  return last(rest)(null, out);',
      '};',
      '',
    ].join('\n'),
    'preset-env/package.json': JSON.stringify({ name: '@babel/preset-env', version: '7.0.0', main: 'index.js' }),
    'preset-env/index.js': 'module.exports = () => ({});\n',
  });
}

/**
 * A git in memory. Commits 0..size-1; `v1.10.4` is commit 0 and `v1.10.5` the last one; the proof passes from commit `fixedAt`.
 * scenario (mutable, read at call time):
 *   untestable: commit indexes that can't be built      tags: { 'v1.10.4': index } to replace the tags
 *   notAncestor: true                                   fail: { checkout|start|run|reset: { code, stderr } }
 *   runThrows: an Error for `bisect run`                 bisectOutput: { code, stdout } to answer `bisect run` with
 *   killAfter: `bisect run` throws after this many steps stepNow: the clock of the steps
 *   quotedTerm: true for the final sentence of Git 2.56 ("is the first 'fixed' commit"), else that of Git 2.45
 * As in git, refs/bisect/fixed is the fixed end after `bisect start`, then each commit answered 'fixed'; `bisect reset` deletes it.
 * log: what happened, in order ('checkout 0', 'test 0', 'bisect start', ...). builds: the commits built, in order.
 */
export function makeRepo({ size = 9, fixedAt = 5, ...scenario } = {}) {
  const shas = Array.from({ length: size }, (_, i) => shaOf(i));
  const state = { head: null, start: null, bisecting: false, fixedRef: null };
  const tags = scenario.tags ?? { 'v1.10.4': 0, 'v1.10.5': size - 1 };
  const log = [];
  const calls = [];
  const builds = [];
  const answer = (code = 0, stdout = '', stderr = '') => ({ code, stdout, stderr });
  const failed = (name) => (scenario.fail?.[name] ? answer(scenario.fail[name].code ?? 128, '', scenario.fail[name].stderr ?? `fatal: ${name}`) : null);

  const build = async ({ sha, cacheDir }) => {
    const index = shas.indexOf(sha);
    builds.push(index);
    const dir = path.join(cacheDir, 'builds', sha);
    if (scenario.untestable?.includes(index)) return { outcome: 'failed', dir, reason: 'build_failed:boom' };
    return { outcome: 'built', dir, reason: null };
  };
  const repro = async ({ versionDir }) => (shas.indexOf(path.basename(versionDir)) >= fixedAt
    ? { outcome: 'passed', reason: 'all_passed' } : { outcome: 'failed_assertion', reason: 'assertion_failed' });
  /** The real testCommit over the fake build and the fake proof run. */
  const test = async (input) => {
    log.push(`test ${shas.indexOf(input.sha)}`);
    return testCommit({ ...input, build, repro });
  };

  async function bisectRun(argv, cwd) {
    if (scenario.runThrows) throw scenario.runThrows;
    if (scenario.bisectOutput) return answer(scenario.bisectOutput.code, scenario.bisectOutput.stdout);
    const out = [];
    const skipped = new Set();
    let [lo, hi] = state.start;
    let steps = 0;
    for (;;) {
      const left = shas.map((_, i) => i).filter((i) => i > lo && i < hi && !skipped.has(i));
      if (left.length === 0) break;
      const mid = left[Math.floor((left.length - 1) / 2)];
      state.head = mid;
      if (steps === scenario.killAfter) throw new Error('the process was killed');
      steps += 1;
      const { exitCode } = await runBisectStep({ argv, cwd, now: () => scenario.stepNow ?? 0, print: (line) => out.push(line), run, test });
      if (exitCode === 255) return answer(255, `${out.join('\n')}\n`, 'error: bisect run failed: exit code 255');
      if (exitCode === 0) lo = mid;
      else if (exitCode === 1) {
        hi = mid;
        state.fixedRef = mid;
      }
      else skipped.add(mid);
    }
    if (hi - lo > 1) return answer(2, `${out.join('\n')}\nThere are only 'skip'ped commits left to test.\n`);
    const term = scenario.quotedTerm ? "'fixed'" : 'fixed';
    return answer(0, `${out.join('\n')}\n${shas[hi]} is the first ${term} commit\ncommit ${shas[hi]}\n    fix: it (#1)\n`);
  }

  async function run(file, args, options = {}) {
    calls.push({ file, args: [...args], options });
    const indexOf = (ref) => (shas.includes(ref) ? shas.indexOf(ref) : tags[ref.replace('^{commit}', '')] ?? -1);
    if (args[0] === 'rev-parse') {
      const moving = { HEAD: state.head, 'refs/bisect/fixed': state.fixedRef };
      const index = args.at(-1) in moving ? moving[args.at(-1)] : indexOf(args.at(-1));
      return index === null || index < 0 ? answer(128, '', 'fatal: Needed a single revision') : answer(0, `${shas[index]}\n`);
    }
    if (args[0] === 'merge-base') {
      log.push('merge-base');
      return answer(scenario.notAncestor ? 1 : 0);
    }
    if (args[0] === 'checkout') {
      log.push(`checkout ${indexOf(args.at(-1))}`);
      state.head = indexOf(args.at(-1));
      return failed('checkout') ?? answer();
    }
    if (args[0] === 'bisect') {
      log.push(`bisect ${args[1]}`);
      if (args[1] === 'reset') {
        state.bisecting = false;
        state.fixedRef = null;
      }
      if (args[1] === 'start') {
        state.bisecting = true;
        state.start = [indexOf(args.at(-1)), indexOf(args.at(-2))];
        state.fixedRef = state.start[1];
      }
      return failed(args[1]) ?? (args[1] === 'run' ? bisectRun(args.slice(4), options.cwd) : answer());
    }
    return answer();
  }
  return { run, test, calls, log, builds, shas, state, scenario };
}
