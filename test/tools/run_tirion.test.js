import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalSandbox, formatSchemaErrors, validateAgainstSchema } from '@future-agi/omega-core';
import {
  DEFAULT_DENY_TOOLS,
  EMPTY_MCP_CONFIG,
  MAX_NIGHT_ID_LENGTH,
  ROLES,
  buildTirionArgs,
  createRoleManifest,
  runTirion,
  sessionIdFor,
} from '../../src/tools/run_tirion.js';

const fixtures = fileURLToPath(new URL('../fixtures/run_tirion/', import.meta.url));
const readFixture = (name) => readFile(path.join(fixtures, name), 'utf8');

// Absolute on whichever OS runs the tests (CI is Linux), and with spaces like the dev machine.
const ROOT = path.parse(process.cwd()).root;
const abs = (...parts) => path.join(ROOT, ...parts);
const CWD = abs('wt', 'issue 929');
const EXE = abs('tools', 'Tirion App', 'tirion.exe');
const NIGHT = 'night-2026-12-21';

const SCHEMA = {
  type: 'object',
  // The recorded Sceptic answers also hold mistakenReport; the short answers written in these tests leave it out.
  properties: { veto: { type: 'boolean' }, reason: { type: 'string' }, mistakenReport: { type: 'boolean' } },
  required: ['veto', 'reason'],
  additionalProperties: false,
};

const RESULT_KEYS = ['costUsd', 'exitCode', 'modelRequests', 'outcome', 'output', 'reason'];

/** The exact array the contract gives for buildTirionArgs. */
function expectedArgs({ role, issue, nightId = NIGHT, cwd, timeoutSec, maxRequests, model, providerProfile, outputSchemaFile, mcpConfig = EMPTY_MCP_CONFIG, hooksConfig, denyTools = DEFAULT_DENY_TOOLS[role] }) {
  const sessionId = role === 'reporter' ? `report-${nightId}` : `issue-${issue}-${role}-${nightId}`;
  return [
    '--prompt', '-', '--cd', cwd, '--access', 'workspace', '--prompt-permission-mode', 'fail-on-ask',
    '--timeout', String(timeoutSec), '--format', 'result-json', '--session-id', sessionId,
    '--resume-existing', '--max-model-requests', String(maxRequests), '--no-memory-auto-save', '--no-subagents',
    ...(providerProfile ? ['--build-provider-profile', providerProfile] : []), '--build-base-model', model,
    '--mcp-config', mcpConfig, ...(hooksConfig ? ['--hooks-config', hooksConfig] : []), ...(outputSchemaFile ? ['--output-schema', `@${outputSchemaFile}`] : []),
    ...denyTools.flatMap((p) => ['--deny-tool', p]),
  ];
}

/** Does a `*`-wildcard deny pattern cover this tool name? */
function covers(patterns, tool) {
  return patterns.some((p) => new RegExp(`^${p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(tool));
}

/** A fake Omega runner that never spawns: records each call, returns `reply` (or reply(input)). */
function fakeRunner(reply) {
  const calls = [];
  const disposed = [];
  return {
    calls,
    disposed,
    async run(input) {
      calls.push(input);
      if (input.sandbox && typeof input.sandbox.dispose === 'function') {
        const original = input.sandbox.dispose.bind(input.sandbox);
        input.sandbox.dispose = async () => {
          disposed.push(input.sandbox);
          return original();
        };
      }
      return typeof reply === 'function' ? reply(input) : reply;
    },
  };
}

const completed = (stdout, extra = {}) => ({ status: 'completed', exitCode: 0, stdout, stderr: '', timedOut: false, cancelled: false, ...extra });
const resultJson = (obj) => JSON.stringify(obj);

async function scratch(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'run tirion '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Base runTirion input on a real scratch dir (the sandbox root). */
async function baseInput(t, runner, overrides = {}) {
  const cwd = await scratch(t);
  return {
    role: 'sceptic',
    issue: 929,
    nightId: NIGHT,
    cwd,
    prompt: 'Review this test.',
    model: 'claude-sonnet-5-5',
    providerProfile: 'claude-plan',
    costCapUsd: 0.5,
    tirionExe: path.join(cwd, 'Tirion App', 'tirion.exe'),
    env: { SystemRoot: path.join(cwd, 'Windows'), ProgramFiles: path.join(cwd, 'Program Files') },
    runner,
    ...overrides,
  };
}

function assertResultShape(result) {
  assert.deepEqual(Object.keys(result).sort(), RESULT_KEYS);
  assert.ok(['ok', 'timeout', 'schema_invalid', 'failed'].includes(result.outcome));
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result, 'plain JSON');
  if (result.outcome !== 'ok') assert.equal(result.output, null);
  if (result.outcome === 'ok') assert.equal(result.reason, null);
  else assert.equal(typeof result.reason, 'string');
}

// ---------- constants ----------

test('ROLES has exactly the fixer, reporter, reproducer and sceptic, frozen', () => {
  assert.deepEqual(Object.keys(ROLES).sort(), ['fixer', 'reporter', 'reproducer', 'sceptic']);
  assert.ok(Object.isFrozen(ROLES));
});

test('EMPTY_MCP_CONFIG is an empty JSON map', () => {
  assert.equal(EMPTY_MCP_CONFIG, '{}');
  assert.deepEqual(JSON.parse(EMPTY_MCP_CONFIG), {});
});

test('DEFAULT_DENY_TOOLS: the Sceptic gets no edits and no shell; neither role browses or delegates', () => {
  assert.ok(Object.isFrozen(DEFAULT_DENY_TOOLS));
  for (const role of ['reproducer', 'sceptic']) {
    const patterns = DEFAULT_DENY_TOOLS[role];
    assert.ok(Array.isArray(patterns) && patterns.length > 0, role);
    assert.ok(patterns.every((p) => typeof p === 'string' && p !== ''));
    for (const tool of ['webfetch', 'websearch', 'delegate']) assert.ok(covers(patterns, tool), `${role} denies ${tool}`);
  }
  const sceptic = DEFAULT_DENY_TOOLS.sceptic;
  for (const tool of ['apply_patch', 'write_file', 'shell']) assert.ok(covers(sceptic, tool), `sceptic denies ${tool}`);
  assert.deepEqual(sceptic.slice(0, 2), ['apply_patch', 'write_file'], 'order from the contract example');
  for (const tool of ['apply_patch', 'write_file']) {
    assert.ok(!covers(DEFAULT_DENY_TOOLS.reproducer, tool), `the reproducer may ${tool} (it writes proof.test.cjs)`);
  }
});

test('DEFAULT_DENY_TOOLS: both roles end with mcp*, which covers every MCP tool name', () => {
  for (const role of ['reproducer', 'sceptic']) {
    const patterns = DEFAULT_DENY_TOOLS[role];
    assert.equal(patterns.at(-1), 'mcp*', role);
    for (const tool of ['mcp__sonarqube__search_sonar_issues_in_projects', 'mcp__omega_docs__get_page', 'mcp_complete', 'mcp_read_resource']) {
      assert.ok(covers(patterns, tool), `${role} denies ${tool}`);
    }
  }
});

test('the contract examples: the exact default deny lists of both roles', () => {
  assert.deepEqual([...DEFAULT_DENY_TOOLS.reproducer], ['shell', 'glob', 'grep', 'list_dir', 'tree_view', 'read_slice', 'webfetch', 'websearch', 'delegate*', 'mcp*']);
  assert.deepEqual([...DEFAULT_DENY_TOOLS.sceptic], ['apply_patch', 'write_file', 'shell', 'webfetch', 'websearch', 'delegate*', 'mcp*']);
});

test('DEFAULT_DENY_TOOLS: the Reproducer is denied the shell and every search and read tool, but may write', () => {
  const reproducer = DEFAULT_DENY_TOOLS.reproducer;
  for (const tool of ['shell', 'glob', 'grep', 'list_dir', 'tree_view', 'read_slice', 'webfetch', 'websearch', 'delegate', 'delegate_review', 'mcp__sonarqube__x']) {
    assert.ok(covers(reproducer, tool), `reproducer denies ${tool}`);
  }
  for (const tool of ['apply_patch', 'write_file']) assert.ok(!covers(reproducer, tool), `reproducer may ${tool}`);
});

test('the contract examples: the exact default deny list of the fixer', () => {
  assert.deepEqual([...DEFAULT_DENY_TOOLS.fixer], [
    'shell', 'webfetch', 'websearch', 'delegate*', 'mcp__omega_docs__*', 'mcp__sonarqube__change_*',
    'mcp_complete', 'mcp_get_prompt', 'mcp_list_prompts', 'mcp_list_resources', 'mcp_read_resource',
  ]);
});

test('DEFAULT_DENY_TOOLS: the fixer edits files but runs no shell, and keeps only SonarQube\'s read tools', () => {
  const fixer = DEFAULT_DENY_TOOLS.fixer;
  for (const tool of ['shell', 'webfetch', 'websearch', 'delegate', 'delegate_review', 'mcp__omega_docs__get_page', 'mcp__sonarqube__change_issue_status', 'mcp_complete', 'mcp_get_prompt', 'mcp_list_prompts', 'mcp_list_resources', 'mcp_read_resource']) {
    assert.ok(covers(fixer, tool), `fixer denies ${tool}`);
  }
  for (const tool of ['apply_patch', 'write_file', 'read_slice', 'grep', 'glob', 'mcp__sonarqube__search_sonar_issues_in_projects', 'mcp__sonarqube__show_rule']) {
    assert.ok(!covers(fixer, tool), `fixer may ${tool}`);
  }
});

test('DEFAULT_DENY_TOOLS: the reporter is read-only like the sceptic and uses no web, delegate or MCP tool', () => {
  const reporter = DEFAULT_DENY_TOOLS.reporter;
  assert.ok(Array.isArray(reporter) && reporter.length > 0);
  assert.ok(reporter.every((p) => typeof p === 'string' && p !== ''));
  for (const tool of ['apply_patch', 'write_file', 'shell', 'webfetch', 'websearch', 'delegate', 'mcp__sonarqube__search_sonar_issues_in_projects', 'mcp__omega_docs__get_page', 'mcp_complete']) {
    assert.ok(covers(reporter, tool), `reporter denies ${tool}`);
  }
});

// ---------- sessionIdFor ----------

test('MAX_NIGHT_ID_LENGTH is 64', () => {
  assert.equal(MAX_NIGHT_ID_LENGTH, 64);
});

test('the contract example: sessionIdFor joins issue, role and night', () => {
  assert.equal(sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'night-2026-12-21' }), 'issue-929-sceptic-night-2026-12-21');
  assert.equal(sessionIdFor({ issue: 12, role: 'reproducer', nightId: 'n1' }), 'issue-12-reproducer-n1');
});

test('sessionIdFor: another night or another role gives another id; the same input the same id', () => {
  const a = sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'night-2026-12-21' });
  assert.equal(a, sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'night-2026-12-21' }));
  assert.notEqual(a, sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'night-2026-12-22' }));
  assert.notEqual(a, sessionIdFor({ issue: 929, role: 'reproducer', nightId: 'night-2026-12-21' }));
});

test('sessionIdFor accepts every allowed night id character and the longest night id', () => {
  for (const nightId of ['a', '9', 'A.b_c-D', 'trial-1', 'x'.repeat(MAX_NIGHT_ID_LENGTH)]) {
    assert.equal(sessionIdFor({ issue: 1, role: 'reproducer', nightId }), `issue-1-reproducer-${nightId}`, nightId);
  }
});

test('the contract example: an invalid nightId throws invalid nightId: <value>', () => {
  assert.throws(() => sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'a/b' }), { name: 'TypeError', message: 'invalid nightId: a/b' });
  for (const nightId of ['', '-a', '.a', '_a', 'a b', 'a\\b', 'a:b', 'nüit', 'x'.repeat(MAX_NIGHT_ID_LENGTH + 1)]) {
    assert.throws(() => sessionIdFor({ issue: 929, role: 'sceptic', nightId }), { name: 'TypeError', message: `invalid nightId: ${nightId}` }, nightId);
  }
  for (const nightId of [undefined, null, 7]) {
    assert.throws(() => sessionIdFor({ issue: 929, role: 'sceptic', nightId }), TypeError, String(nightId));
  }
});

test('sessionIdFor rejects an unknown role or a bad issue', () => {
  for (const bad of [{ role: 'judge' }, { role: 'toString' }, { issue: 0 }, { issue: 1.5 }, { issue: '929' }]) {
    assert.throws(() => sessionIdFor({ issue: 929, role: 'sceptic', nightId: 'n1', ...bad }), TypeError, JSON.stringify(bad));
  }
});

test('sessionIdFor: the fixer has an issue-<issue>-fixer-<night> id', () => {
  assert.equal(sessionIdFor({ issue: 929, role: 'fixer', nightId: 'night-2026-12-21' }), 'issue-929-fixer-night-2026-12-21');
});

test('sessionIdFor: the reporter id is report-<nightId> and the issue is ignored', () => {
  assert.equal(sessionIdFor({ issue: 1, role: 'reporter', nightId: 'night-2026-12-21' }), 'report-night-2026-12-21');
  assert.equal(sessionIdFor({ issue: 999, role: 'reporter', nightId: 'night-2026-12-21' }), 'report-night-2026-12-21');
  assert.equal(sessionIdFor({ issue: 'not a number', role: 'reporter', nightId: 'n1' }), 'report-n1');
  assert.equal(sessionIdFor({ role: 'reporter', nightId: 'n1' }), 'report-n1');
  assert.notEqual(sessionIdFor({ role: 'reporter', nightId: 'n1' }), sessionIdFor({ role: 'reporter', nightId: 'n2' }));
});

test('sessionIdFor: the reporter still needs a valid nightId', () => {
  assert.throws(() => sessionIdFor({ issue: 1, role: 'reporter', nightId: 'a/b' }), { name: 'TypeError', message: 'invalid nightId: a/b' });
});

test('sessionIdFor never returns more than 128 characters', () => {
  const id = sessionIdFor({ issue: 999999, role: 'reproducer', nightId: 'x'.repeat(MAX_NIGHT_ID_LENGTH) });
  assert.ok(id.length <= 128, String(id.length));
});

// ---------- buildTirionArgs ----------

const ARGS_BASE = { role: 'sceptic', issue: 929, nightId: NIGHT, cwd: CWD, timeoutSec: 300, maxRequests: 8, model: 'claude-sonnet-5-5' };

test('the contract example: the exact sceptic argument array', () => {
  const input = { ...ARGS_BASE, providerProfile: 'claude-plan' };
  const args = buildTirionArgs(input);
  assert.deepEqual(args, expectedArgs(input));
  assert.deepEqual(args.slice(0, 4), ['--prompt', '-', '--cd', CWD]);
  const at = args.indexOf('--session-id');
  assert.deepEqual(args.slice(at, at + 3), ['--session-id', 'issue-929-sceptic-night-2026-12-21', '--resume-existing']);
  assert.deepEqual(args.slice(args.indexOf('--deny-tool'), args.indexOf('--deny-tool') + 4), ['--deny-tool', 'apply_patch', '--deny-tool', 'write_file']);
  assert.deepEqual(args.slice(-2), ['--deny-tool', 'mcp*']);
});

test('by default the args of both roles end with --deny-tool mcp*', () => {
  for (const role of ['reproducer', 'sceptic']) {
    assert.deepEqual(buildTirionArgs({ ...ARGS_BASE, role }).slice(-2), ['--deny-tool', 'mcp*'], role);
  }
});

test('the session id is sessionIdFor of the issue, role and night', () => {
  for (const role of ['reproducer', 'sceptic']) {
    for (const nightId of ['n1', 'night-2026-12-22']) {
      const args = buildTirionArgs({ ...ARGS_BASE, role, nightId });
      assert.equal(args[args.indexOf('--session-id') + 1], sessionIdFor({ issue: 929, role, nightId }));
    }
  }
});

test('the reproducer gets its own session id and its own deny list', () => {
  const input = { ...ARGS_BASE, role: 'reproducer', issue: 12 };
  const args = buildTirionArgs(input);
  assert.deepEqual(args, expectedArgs(input));
  assert.ok(args.includes('issue-12-reproducer-night-2026-12-21'));
  assert.ok(!args.includes('--build-provider-profile'), 'omitted providerProfile: no flag');
  assert.ok(!args.includes('--output-schema'), 'omitted outputSchemaFile: no flag');
});

test('the reproducer\'s default deny flags start with shell and the search and read tools, and end with mcp*', () => {
  const args = buildTirionArgs({ ...ARGS_BASE, role: 'reproducer' });
  const at = args.indexOf('--deny-tool');
  assert.deepEqual(args.slice(at), [
    '--deny-tool', 'shell', '--deny-tool', 'glob', '--deny-tool', 'grep', '--deny-tool', 'list_dir',
    '--deny-tool', 'tree_view', '--deny-tool', 'read_slice', '--deny-tool', 'webfetch', '--deny-tool', 'websearch',
    '--deny-tool', 'delegate*', '--deny-tool', 'mcp*',
  ]);
});

test('--prompt-permission-mode fail-on-ask stays for both roles, with default and custom deny lists', () => {
  for (const role of ['reproducer', 'sceptic']) {
    for (const extra of [{}, { denyTools: [] }, { denyTools: ['x'] }]) {
      const args = buildTirionArgs({ ...ARGS_BASE, role, ...extra });
      assert.deepEqual(args.slice(6, 8), ['--prompt-permission-mode', 'fail-on-ask'], role);
    }
  }
});

test('the prompt is never in the arguments; it goes on stdin', () => {
  const args = buildTirionArgs(ARGS_BASE);
  assert.deepEqual(args.slice(0, 2), ['--prompt', '-']);
  assert.equal(args.filter((a) => a === '--prompt').length, 1);
});

test('the least-privilege flags are always there', () => {
  const args = buildTirionArgs(ARGS_BASE);
  for (const [flag, value] of [['--access', 'workspace'], ['--prompt-permission-mode', 'fail-on-ask'], ['--format', 'result-json'], ['--mcp-config', '{}']]) {
    assert.equal(args[args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(args.includes('--no-memory-auto-save'));
  assert.ok(args.includes('--no-subagents'));
  assert.ok(!args.includes('--model'), 'headless Tirion has no --model flag');
});

test('outputSchemaFile, mcpConfig and denyTools are passed in place, in order', () => {
  const input = {
    ...ARGS_BASE,
    providerProfile: 'openai-key',
    outputSchemaFile: abs('schemas dir', 'sceptic.schema.json'),
    mcpConfig: '{"sonarqube":{"command":"x"}}',
    denyTools: ['shell', 'web*', 'mcp__*'],
  };
  const args = buildTirionArgs(input);
  assert.deepEqual(args, expectedArgs(input));
  assert.deepEqual(args.slice(-6), ['--deny-tool', 'shell', '--deny-tool', 'web*', '--deny-tool', 'mcp__*']);
  assert.equal(args[args.indexOf('--output-schema') + 1], `@${input.outputSchemaFile}`);
});

test('an empty denyTools gives no --deny-tool flags', () => {
  const input = { ...ARGS_BASE, denyTools: [] };
  const args = buildTirionArgs(input);
  assert.deepEqual(args, expectedArgs(input));
  assert.ok(!args.includes('--deny-tool'));
});

test('pure: the same input gives the same array, and the caller\'s denyTools is untouched', () => {
  const denyTools = ['a', 'b'];
  const input = { ...ARGS_BASE, denyTools };
  assert.deepEqual(buildTirionArgs(input), buildTirionArgs(input));
  assert.deepEqual(denyTools, ['a', 'b']);
  assert.ok(buildTirionArgs(ARGS_BASE).every((a) => typeof a === 'string'));
});

test('the contract examples: an unknown role and a relative cwd throw', () => {
  assert.throws(
    () => buildTirionArgs({ role: 'judge', issue: 929, nightId: 'n1', cwd: abs('wt'), timeoutSec: 1, maxRequests: 1, model: 'm' }),
    { name: 'TypeError', message: 'role must be one of reproducer, sceptic, fixer, reporter' },
  );
  assert.throws(
    () => buildTirionArgs({ role: 'reproducer', issue: 929, nightId: 'n1', cwd: 'wt', timeoutSec: 1, maxRequests: 1, model: 'm' }),
    { name: 'TypeError', message: 'cwd must be an absolute path' },
  );
});

test('buildTirionArgs requires a valid nightId', () => {
  assert.throws(() => buildTirionArgs({ ...ARGS_BASE, nightId: 'a/b' }), { name: 'TypeError', message: 'invalid nightId: a/b' });
  assert.throws(() => buildTirionArgs({ ...ARGS_BASE, nightId: 'x'.repeat(MAX_NIGHT_ID_LENGTH + 1) }), {
    name: 'TypeError',
    message: `invalid nightId: ${'x'.repeat(MAX_NIGHT_ID_LENGTH + 1)}`,
  });
  const { nightId, ...withoutNight } = ARGS_BASE;
  assert.ok(nightId);
  assert.throws(() => buildTirionArgs(withoutNight), TypeError);
});

test('invalid input throws TypeError', async (t) => {
  const cases = {
    'role judge': { role: 'judge' },
    'role empty': { role: '' },
    'role missing': { role: undefined },
    'role toString': { role: 'toString' },
    'role __proto__': { role: '__proto__' },
    'issue 0': { issue: 0 },
    'issue negative': { issue: -929 },
    'issue fraction': { issue: 92.9 },
    'issue string': { issue: '929' },
    'issue NaN': { issue: Number.NaN },
    'issue missing': { issue: undefined },
    'nightId missing': { nightId: undefined },
    'nightId empty': { nightId: '' },
    'nightId with a space': { nightId: 'night 1' },
    'nightId with a slash': { nightId: 'a/b' },
    'nightId starting with a dash': { nightId: '-n' },
    'nightId number': { nightId: 1 },
    'timeoutSec 0': { timeoutSec: 0 },
    'timeoutSec fraction': { timeoutSec: 1.5 },
    'timeoutSec string': { timeoutSec: '300' },
    'maxRequests 0': { maxRequests: 0 },
    'maxRequests Infinity': { maxRequests: Infinity },
    'cwd relative dot': { cwd: './wt' },
    'cwd missing': { cwd: undefined },
    'outputSchemaFile relative': { outputSchemaFile: 'schemas/sceptic.schema.json' },
    'model empty': { model: '' },
    'model missing': { model: undefined },
    'model number': { model: 5 },
    'providerProfile empty': { providerProfile: '' },
    'providerProfile number': { providerProfile: 1 },
    'mcpConfig empty': { mcpConfig: '' },
    'mcpConfig object': { mcpConfig: {} },
    'hooksConfig empty': { hooksConfig: '' },
    'hooksConfig number': { hooksConfig: 5 },
    'hooksConfig object': { hooksConfig: {} },
    'denyTools string': { denyTools: 'shell' },
    'denyTools with empty': { denyTools: ['shell', ''] },
    'denyTools with number': { denyTools: [1] },
  };
  for (const [name, override] of Object.entries(cases)) {
    await t.test(name, () => assert.throws(() => buildTirionArgs({ ...ARGS_BASE, ...override }), TypeError));
  }
});

const HOOKS = '{"hooks":{"PreToolUse":[]}}';

test('the fixer and the reporter get exactly the contract argument array and their own deny lists', () => {
  for (const role of ['fixer', 'reporter']) {
    const input = { ...ARGS_BASE, role, providerProfile: 'claude-plan' };
    const args = buildTirionArgs(input);
    assert.deepEqual(args, expectedArgs(input), role);
    assert.deepEqual(args.slice(6, 8), ['--prompt-permission-mode', 'fail-on-ask'], role);
    assert.deepEqual(args.slice(args.indexOf('--deny-tool')), DEFAULT_DENY_TOOLS[role].flatMap((p) => ['--deny-tool', p]), role);
  }
});

test('the fixer\'s session id is issue-<issue>-fixer-<night>; its default deny flags end with the last MCP prompt tool', () => {
  const args = buildTirionArgs({ ...ARGS_BASE, role: 'fixer', issue: 12 });
  assert.equal(args[args.indexOf('--session-id') + 1], 'issue-12-fixer-night-2026-12-21');
  assert.deepEqual(args.slice(-2), ['--deny-tool', 'mcp_read_resource']);
  assert.ok(!args.includes('apply_patch'), 'the fixer may edit');
});

test('the reporter\'s session id is report-<night>, whatever the issue', () => {
  const a = buildTirionArgs({ ...ARGS_BASE, role: 'reporter', issue: 1 });
  const b = buildTirionArgs({ ...ARGS_BASE, role: 'reporter', issue: 999 });
  assert.deepEqual(a, b);
  assert.equal(a[a.indexOf('--session-id') + 1], 'report-night-2026-12-21');
  assert.equal(a[a.indexOf('--session-id') + 2], '--resume-existing');
  const { issue, ...withoutIssue } = ARGS_BASE;
  assert.ok(issue);
  assert.deepEqual(buildTirionArgs({ ...withoutIssue, role: 'reporter' }), a, 'no issue needed for the reporter');
  assert.deepEqual(buildTirionArgs({ ...ARGS_BASE, role: 'reporter', issue: 'x' }), a, 'any issue value');
});

test('the reporter still needs a valid nightId, timeoutSec and maxRequests', () => {
  for (const override of [{ nightId: 'a/b' }, { nightId: undefined }, { timeoutSec: 0 }, { maxRequests: 1.5 }]) {
    assert.throws(() => buildTirionArgs({ ...ARGS_BASE, role: 'reporter', ...override }), TypeError, JSON.stringify(override));
  }
});

test('the other roles still need a positive integer issue', () => {
  for (const role of ['reproducer', 'sceptic', 'fixer']) {
    assert.throws(() => buildTirionArgs({ ...ARGS_BASE, role, issue: 0 }), TypeError, role);
    assert.throws(() => buildTirionArgs({ ...ARGS_BASE, role, issue: undefined }), TypeError, role);
  }
});

test('hooksConfig gives --hooks-config right after the --mcp-config pair', () => {
  const input = { ...ARGS_BASE, role: 'fixer', hooksConfig: HOOKS };
  const args = buildTirionArgs(input);
  assert.deepEqual(args, expectedArgs(input));
  const at = args.indexOf('--mcp-config');
  assert.deepEqual(args.slice(at, at + 4), ['--mcp-config', '{}', '--hooks-config', HOOKS]);
  assert.equal(args.filter((a) => a === '--hooks-config').length, 1);
});

test('hooksConfig comes before --output-schema and before the deny flags, and after a custom mcpConfig', () => {
  const input = {
    ...ARGS_BASE,
    role: 'fixer',
    providerProfile: 'claude-plan',
    mcpConfig: '{"a":{}}',
    hooksConfig: HOOKS,
    outputSchemaFile: abs('s', 'fixer.schema.json'),
    denyTools: ['shell'],
  };
  const args = buildTirionArgs(input);
  assert.deepEqual(args, expectedArgs(input));
  const at = args.indexOf('--mcp-config');
  assert.deepEqual(args.slice(at, at + 4), ['--mcp-config', '{"a":{}}', '--hooks-config', HOOKS]);
  assert.ok(args.indexOf('--hooks-config') < args.indexOf('--output-schema'));
  assert.ok(args.indexOf('--hooks-config') < args.indexOf('--deny-tool'));
});

test('without hooksConfig there is no --hooks-config flag, for any role', () => {
  for (const role of ['reproducer', 'sceptic', 'fixer', 'reporter']) {
    assert.ok(!buildTirionArgs({ ...ARGS_BASE, role }).includes('--hooks-config'), role);
  }
});

// ---------- createRoleManifest ----------

test('the contract examples: sceptic and reporter are reviewers, reproducer and fixer implementers', () => {
  assert.deepEqual(createRoleManifest({ role: 'sceptic', tirionExe: EXE }).roles, ['reviewer']);
  assert.deepEqual(createRoleManifest({ role: 'reporter', tirionExe: EXE }).roles, ['reviewer']);
  assert.deepEqual(createRoleManifest({ role: 'reproducer', tirionExe: EXE }).roles, ['implementer']);
  assert.deepEqual(createRoleManifest({ role: 'fixer', tirionExe: EXE }).roles, ['implementer']);
  assert.equal(createRoleManifest({ role: 'fixer', tirionExe: EXE }).adapterId, 'nightshift-fixer');
  assert.equal(createRoleManifest({ role: 'reporter', tirionExe: EXE }).adapterId, 'nightshift-reporter');
  assert.equal(createRoleManifest({ role: 'reproducer', tirionExe: EXE }).adapterId, 'nightshift-reproducer');
});

test('the manifest fields for each role', () => {
  for (const role of ['reproducer', 'sceptic', 'fixer', 'reporter']) {
    const manifest = createRoleManifest({ role, tirionExe: EXE });
    assert.equal(manifest.adapterId, `nightshift-${role}`);
    assert.equal(manifest.name, `NightShift ${role}`);
    assert.equal(manifest.command, EXE);
    assert.deepEqual(manifest.args, []);
    assert.equal(manifest.taskDelivery, 'stdin');
    assert.deepEqual([...manifest.capabilityRefs], [...ROLES[role].capabilities]);
    assert.deepEqual([...manifest.secretRefs], ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA']);
    assert.deepEqual([...manifest.envVarRefs], ['TIRION_SESSION_COST_CAP_USD']);
    assert.equal(manifest.supportsResume, true);
    assert.equal(manifest.supportsReview, role === 'sceptic');
    assert.equal(manifest.createdAt, '2026-12-19T00:00:00.000Z');
  }
});

test('the manifest is deterministic and plain JSON', () => {
  const a = createRoleManifest({ role: 'sceptic', tirionExe: EXE });
  const b = createRoleManifest({ role: 'sceptic', tirionExe: EXE });
  assert.deepEqual(a, b);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), a);
  assert.notDeepEqual(a, createRoleManifest({ role: 'sceptic', tirionExe: abs('other', 'tirion.exe') }));
  assert.notDeepEqual(a, createRoleManifest({ role: 'reproducer', tirionExe: EXE }));
});

test('createRoleManifest rejects an unknown role or a bad exe path', () => {
  assert.throws(() => createRoleManifest({ role: 'judge', tirionExe: EXE }), TypeError);
  for (const role of ['fixer', 'reporter']) {
    assert.throws(() => createRoleManifest({ role, tirionExe: 'tirion.exe' }), TypeError, role);
  }
  assert.throws(() => createRoleManifest({ role: 'sceptic', tirionExe: 'tirion.exe' }), TypeError);
  assert.throws(() => createRoleManifest({ role: 'sceptic' }), TypeError);
  assert.throws(() => createRoleManifest({ role: 'sceptic', tirionExe: 42 }), TypeError);
});

// ---------- runTirion: what the runner is given ----------

test('the runner gets the prompt on stdin, the exact args, the cwd, the time limit and the signal', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const controller = new AbortController();
  const input = await baseInput(t, runner, { prompt: 'PROMPT TEXT', timeoutSec: 120, maxRequests: 6, signal: controller.signal });
  await runTirion(input);
  assert.equal(runner.calls.length, 1);
  const call = runner.calls[0];
  assert.equal(call.task, 'PROMPT TEXT');
  assert.equal(call.stdin, 'PROMPT TEXT');
  assert.equal(call.cwd, input.cwd);
  assert.equal(call.timeoutMs, 150_000, 'timeoutSec + 30 s');
  assert.equal(call.signal, controller.signal);
  assert.equal(call.profile.command, input.tirionExe);
  assert.equal(call.profile.id, 'issue-929-sceptic-night-2026-12-21', 'the Omega profile id is the session id');
  assert.deepEqual([...call.profile.args], buildTirionArgs({
    role: 'sceptic', issue: 929, nightId: NIGHT, cwd: input.cwd, timeoutSec: 120, maxRequests: 6,
    model: 'claude-sonnet-5-5', providerProfile: 'claude-plan',
  }));
  assert.ok(!call.profile.args.includes('PROMPT TEXT'), 'the prompt is not an argument');
});

test('the defaults: timeoutSec 600, maxRequests 40, the role\'s deny list, no MCP servers', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const input = await baseInput(t, runner, { role: 'reproducer', providerProfile: undefined });
  await runTirion(input);
  const call = runner.calls[0];
  assert.equal(call.timeoutMs, 630_000);
  assert.deepEqual([...call.profile.args], expectedArgs({
    role: 'reproducer', issue: 929, cwd: input.cwd, timeoutSec: 600, maxRequests: 40, model: 'claude-sonnet-5-5',
  }));
  assert.ok(call.profile.args.includes('issue-929-reproducer-night-2026-12-21'));
  assert.ok(call.profile.args.includes('--resume-existing'));
  assert.deepEqual([...call.profile.args].slice(-2), ['--deny-tool', 'mcp*']);
});

test('another night gives another session id and profile id; the same night the same', async (t) => {
  const seen = [];
  for (const nightId of ['night-2026-12-21', 'night-2026-12-21', 'night-2026-12-22']) {
    const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
    await runTirion(await baseInput(t, runner, { nightId }));
    const { profile } = runner.calls[0];
    assert.equal(profile.id, sessionIdFor({ issue: 929, role: 'sceptic', nightId }));
    assert.equal(profile.args[profile.args.indexOf('--session-id') + 1], profile.id);
    seen.push(profile.id);
  }
  assert.equal(seen[0], seen[1]);
  assert.notEqual(seen[0], seen[2]);
});

test('outputSchemaFile, denyTools and mcpConfig reach the args', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const input = await baseInput(t, runner, {
    outputSchemaFile: abs('s', 'sceptic.schema.json'),
    denyTools: ['shell'],
    mcpConfig: '{"a":{}}',
    providerProfile: 'openai-key',
  });
  await runTirion(input);
  assert.deepEqual([...runner.calls[0].profile.args], expectedArgs({
    role: 'sceptic', issue: 929, cwd: input.cwd, timeoutSec: 600, maxRequests: 40, model: 'claude-sonnet-5-5',
    providerProfile: 'openai-key', outputSchemaFile: abs('s', 'sceptic.schema.json'), denyTools: ['shell'], mcpConfig: '{"a":{}}',
  }));
});

test('the fixer and the reporter run with their own args, deny list and (fixer) hooks config', async (t) => {
  for (const role of ['fixer', 'reporter']) {
    const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
    const input = await baseInput(t, runner, { role, issue: 77, hooksConfig: role === 'fixer' ? HOOKS : undefined, providerProfile: undefined });
    const result = await runTirion(input);
    assert.equal(result.outcome, 'ok', role);
    assertResultShape(result);
    const { profile } = runner.calls[0];
    assert.deepEqual([...profile.args], expectedArgs({
      role, issue: 77, cwd: input.cwd, timeoutSec: 600, maxRequests: 40, model: 'claude-sonnet-5-5', hooksConfig: input.hooksConfig,
    }), role);
    const sessionId = role === 'reporter' ? `report-${NIGHT}` : `issue-77-${role}-${NIGHT}`;
    assert.equal(profile.args[profile.args.indexOf('--session-id') + 1], sessionId, role);
    assert.equal(profile.command, input.tirionExe);
  }
});

test('the reporter\'s run ignores the issue: any issue gives the same session', async (t) => {
  const sessions = [];
  for (const issue of [1, 500]) {
    const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
    await runTirion(await baseInput(t, runner, { role: 'reporter', issue }));
    const { args } = runner.calls[0].profile;
    sessions.push(args[args.indexOf('--session-id') + 1]);
  }
  assert.deepEqual(sessions, [`report-${NIGHT}`, `report-${NIGHT}`]);
});

test('hooksConfig reaches the runner\'s args after --mcp-config', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const input = await baseInput(t, runner, { role: 'fixer', hooksConfig: HOOKS, mcpConfig: '{"x":{}}' });
  await runTirion(input);
  const args = [...runner.calls[0].profile.args];
  const at = args.indexOf('--mcp-config');
  assert.deepEqual(args.slice(at, at + 4), ['--mcp-config', '{"x":{}}', '--hooks-config', HOOKS]);
});

test('the sandbox: local, rooted at cwd, no inherited env, secrets by name only, the exe allowlisted', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const input = await baseInput(t, runner, {
    extraPath: [abs('node bin'), 'relative/bin'],
    env: {
      SystemRoot: abs('Win Root'),
      ProgramFiles: abs('Prog Files'),
      USERPROFILE: 'HOST-USERPROFILE-SECRET',
      APPDATA: 'HOST-APPDATA-SECRET',
      GITHUB_TOKEN: 'HOST-GITHUB-TOKEN',
      PATH: 'HOST-PATH',
    },
  });
  await runTirion(input);
  const { sandbox } = runner.calls[0];
  assert.ok(sandbox instanceof LocalSandbox);
  const policy = sandbox.policy;
  assert.equal(policy.root, input.cwd);
  assert.equal(policy.inheritEnv, false);
  assert.deepEqual([...policy.secretEnv].sort(), ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE']);
  assert.deepEqual([...policy.commandAllowlist], [input.tirionExe]);
  assert.ok(path.isAbsolute(policy.commandAllowlist[0]));

  assert.deepEqual(Object.keys(policy.env).sort(), ['PATH', 'SystemRoot', 'TIRION_SESSION_COST_CAP_USD']);
  assert.equal(Number(policy.env.TIRION_SESSION_COST_CAP_USD), 0.5);
  assert.equal(policy.env.SystemRoot, abs('Win Root'));
  assert.equal(policy.env.PATH, [
    path.dirname(input.tirionExe),
    path.join(abs('Prog Files'), 'PowerShell', '7'),
    path.join(abs('Win Root'), 'System32'),
    abs('Win Root'),
    abs('node bin'),
  ].join(path.delimiter));

  // nothing secret travels as a plain value anywhere the runner can see
  const seen = JSON.stringify({ policy, env: runner.calls[0].env ?? null, profileEnv: runner.calls[0].profile.env ?? null });
  for (const secret of ['HOST-USERPROFILE-SECRET', 'HOST-APPDATA-SECRET', 'HOST-GITHUB-TOKEN', 'HOST-PATH']) {
    assert.ok(!seen.includes(secret), secret);
  }
  for (const extra of [runner.calls[0].env, runner.calls[0].profile.env]) {
    if (extra) {
      for (const key of Object.keys(extra)) {
        assert.ok(['PATH', 'SystemRoot', 'TIRION_SESSION_COST_CAP_USD'].includes(key), `unexpected env ${key}`);
      }
    }
  }
});

test('the pinned PATH drops relative entries and duplicates', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const input = await baseInput(t, runner);
  input.extraPath = ['bin', path.dirname(input.tirionExe), input.env.SystemRoot, path.join(input.cwd, 'extra')];
  await runTirion(input);
  const entries = runner.calls[0].sandbox.policy.env.PATH.split(path.delimiter);
  assert.ok(entries.every((e) => path.isAbsolute(e)));
  assert.equal(new Set(entries).size, entries.length);
  assert.equal(entries[0], path.dirname(input.tirionExe));
  assert.equal(entries.at(-1), path.join(input.cwd, 'extra'));
});

test('the sandbox is disposed after the run', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  await runTirion(await baseInput(t, runner));
  assert.equal(runner.disposed.length, 1);
  assert.equal(runner.disposed[0], runner.calls[0].sandbox);
});

// ---------- runTirion: reading the result ----------

test('the contract example: the recorded Sceptic probe with a schema is ok', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-result.json')));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.deepEqual(result, {
    outcome: 'ok',
    output: { reason: 'probe ok', mistakenReport: false, veto: false },
    costUsd: 0.072196,
    modelRequests: 1,
    exitCode: 0,
    reason: null,
  });
  assertResultShape(result);
});

test('without a schema the output is final_text as a string', async (t) => {
  const fixture = await readFixture('sceptic-result.json');
  const runner = fakeRunner(completed(fixture));
  const result = await runTirion(await baseInput(t, runner));
  assert.deepEqual(result, {
    outcome: 'ok',
    output: JSON.parse(fixture).final_text,
    costUsd: 0.072196,
    modelRequests: 1,
    exitCode: 0,
    reason: null,
  });
});

test('without a schema a missing final_text is the empty string', async (t) => {
  const runner = fakeRunner(completed(resultJson({ outcome: { status: 'completed' }, exit_code: 0 })));
  const result = await runTirion(await baseInput(t, runner));
  assert.deepEqual(result, { outcome: 'ok', output: '', costUsd: null, modelRequests: null, exitCode: 0, reason: null });
});

test('costUsd is the turn\'s estimate only, not the session\'s', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-veto.json')));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.costUsd, 0.15);
  assert.equal(result.modelRequests, 3);
});

test('the answer can be in a ```json fence inside final_text', async (t) => {
  const runner = fakeRunner(completed(await readFixture('sceptic-veto.json')));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(result.output, { reason: '  The expected value 2018-01-01 is not in the issue.  ', mistakenReport: false, veto: true });
});

test('the answer can be the outermost {...} inside prose', async (t) => {
  const runner = fakeRunner(completed(resultJson({
    outcome: { status: 'completed' },
    final_text: 'My verdict is {"veto": true, "reason": "made up"} and that is final.',
  })));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(result.output, { veto: true, reason: 'made up' });
});

test('an unclosed ```json fence in a long text still finds the later object quickly', async (t) => {
  const text = '```json\n' + 'x '.repeat(100000) + '\n{"veto":false,"reason":"late object"}';
  const runner = fakeRunner(completed(resultJson({ outcome: { status: 'completed' }, final_text: text })));
  const input = await baseInput(t, runner, { schema: SCHEMA });
  const start = performance.now();
  const result = await runTirion(input);
  const elapsed = performance.now() - start;
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(result.output, { veto: false, reason: 'late object' });
  assert.ok(elapsed < 1000, `took ${elapsed} ms`);
});

test('a long text of fence openers with no JSON is answer_not_json and fails fast', async (t) => {
  const text = '```\n  '.repeat(33334);
  const runner = fakeRunner(completed(resultJson({ outcome: { status: 'completed' }, final_text: text })));
  const input = await baseInput(t, runner, { schema: SCHEMA });
  const start = performance.now();
  const result = await runTirion(input);
  const elapsed = performance.now() - start;
  assert.equal(result.outcome, 'schema_invalid');
  assert.equal(result.reason, 'answer_not_json');
  assert.ok(elapsed < 1000, `took ${elapsed} ms`);
});

test('an upper-case ```JSON fence inside prose is read', async (t) => {
  const runner = fakeRunner(completed(resultJson({
    outcome: { status: 'completed' },
    final_text: 'Here it is:\n```JSON\n{"veto": true, "reason": "upper"}\n```\nDone.',
  })));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(result.output, { veto: true, reason: 'upper' });
});

test('a fence with no language inside prose is read', async (t) => {
  const runner = fakeRunner(completed(resultJson({
    outcome: { status: 'completed' },
    final_text: 'Here it is:\n```\n{"veto": false, "reason": "plain"}\n```\nDone.',
  })));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.outcome, 'ok');
  assert.deepEqual(result.output, { veto: false, reason: 'plain' });
});

test('structured_output wins over final_text', async (t) => {
  const runner = fakeRunner(completed(resultJson({
    outcome: { status: 'completed' },
    final_text: 'not json at all',
    structured_output: { veto: false, reason: 'from structured output' },
    usage: { turn: { estimated_usd_micros: 10 } },
    model_steps: 2,
  })));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.deepEqual(result, { outcome: 'ok', output: { veto: false, reason: 'from structured output' }, costUsd: 0.00001, modelRequests: 2, exitCode: 0, reason: null });
});

test('an invalid structured_output is schema_invalid even when final_text is valid', async (t) => {
  const bad = { veto: 'yes' };
  const runner = fakeRunner(completed(resultJson({
    outcome: { status: 'completed' },
    final_text: '{"veto": false, "reason": "ok"}',
    structured_output: bad,
  })));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.outcome, 'schema_invalid');
  assert.equal(result.reason, formatSchemaErrors(validateAgainstSchema(bad, SCHEMA).errors, 'answer'));
});

test('schema_invalid answer_not_json when final_text holds no JSON (cost and steps kept)', async (t) => {
  const runner = fakeRunner(completed(await readFixture('final-text-prose.json')));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.deepEqual(result, { outcome: 'schema_invalid', output: null, costUsd: 0.001, modelRequests: 2, exitCode: 0, reason: 'answer_not_json' });
  assertResultShape(result);
});

test('schema_invalid answer_not_json when final_text is missing', async (t) => {
  const runner = fakeRunner(completed(resultJson({ outcome: { status: 'completed' } })));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.equal(result.outcome, 'schema_invalid');
  assert.equal(result.reason, 'answer_not_json');
});

test('a JSON answer that fails the schema gives Omega\'s formatSchemaErrors text', async (t) => {
  for (const answer of [{ veto: 'no' }, { veto: true, reason: 'x', extra: 1 }, { reason: 5 }]) {
    const runner = fakeRunner(completed(resultJson({ outcome: { status: 'completed' }, final_text: JSON.stringify(answer), model_steps: 1 })));
    const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
    assert.deepEqual(result, {
      outcome: 'schema_invalid',
      output: null,
      costUsd: null,
      modelRequests: 1,
      exitCode: 0,
      reason: formatSchemaErrors(validateAgainstSchema(answer, SCHEMA).errors, 'answer'),
    }, JSON.stringify(answer));
  }
});

test('the contract example: exit 143 is timeout exit_143', async (t) => {
  const runner = fakeRunner({ status: 'failed', exitCode: 143, stdout: '{"outcome":{"status":"cancelled"}}', stderr: '' });
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.deepEqual(result, { outcome: 'timeout', output: null, costUsd: null, modelRequests: null, exitCode: 143, reason: 'exit_143' });
});

test('a recorded exit-143 result keeps its cost and steps', async (t) => {
  const runner = fakeRunner({ status: 'failed', exitCode: 143, stdout: await readFixture('timeout-143.json'), stderr: '', timedOut: false, cancelled: false });
  const result = await runTirion(await baseInput(t, runner));
  assert.deepEqual(result, { outcome: 'timeout', output: null, costUsd: 0.05, modelRequests: 5, exitCode: 143, reason: 'exit_143' });
});

test('exit 143 wins over a cancelled flag (timeout is checked first)', async (t) => {
  const runner = fakeRunner({ status: 'cancelled', exitCode: 143, stdout: '', stderr: '', timedOut: false, cancelled: true });
  const result = await runTirion(await baseInput(t, runner));
  assert.equal(result.outcome, 'timeout');
  assert.equal(result.reason, 'exit_143');
});

test('the runner timing out is timeout runner_timeout', async (t) => {
  for (const reply of [
    { status: 'failed', exitCode: null, stdout: '', stderr: '', timedOut: true, cancelled: false },
    { status: 'timed_out', exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: false },
    { status: 'timed_out', stdout: '', stderr: '' },
    { status: 'cancelled', exitCode: null, stdout: '', stderr: '', timedOut: true, cancelled: true },
  ]) {
    const result = await runTirion(await baseInput(t, fakeRunner(reply)));
    assert.deepEqual(result, { outcome: 'timeout', output: null, costUsd: null, modelRequests: null, exitCode: null, reason: 'runner_timeout' }, JSON.stringify(reply));
  }
});

test('a cancelled run is failed cancelled', async (t) => {
  for (const reply of [
    { status: 'cancelled', exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true },
    { status: 'cancelled', exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: false },
    { status: 'failed', exitCode: 1, stdout: '', stderr: 'killed', timedOut: false, cancelled: true },
  ]) {
    const result = await runTirion(await baseInput(t, fakeRunner(reply)));
    assert.equal(result.outcome, 'failed', JSON.stringify(reply));
    assert.equal(result.reason, 'cancelled');
    assert.equal(result.output, null);
  }
});

test('aborting the signal: the runner sees it aborted and its cancellation is reported', async (t) => {
  const controller = new AbortController();
  const runner = fakeRunner((input) => {
    controller.abort();
    assert.equal(input.signal.aborted, true);
    return { status: 'cancelled', exitCode: null, stdout: '', stderr: '', timedOut: false, cancelled: true };
  });
  const result = await runTirion(await baseInput(t, runner, { signal: controller.signal }));
  assert.equal(runner.calls[0].signal, controller.signal);
  assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: null, modelRequests: null, exitCode: null, reason: 'cancelled' });
});

test('the recorded --output-schema refusal is failed with Tirion\'s error', async (t) => {
  const stdout = await readFixture('output-schema-unsupported.json');
  const runner = fakeRunner({ status: 'failed', exitCode: 1, stdout, stderr: 'some stderr line', timedOut: false, cancelled: false });
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA, outputSchemaFile: abs('s', 'sceptic.schema.json') }));
  assert.deepEqual(result, {
    outcome: 'failed',
    output: null,
    costUsd: null,
    modelRequests: 0,
    exitCode: 1,
    reason: JSON.parse(stdout).error,
  });
});

test('a non-zero exit uses the first line of Tirion\'s error', async (t) => {
  const runner = fakeRunner({ status: 'failed', exitCode: 2, stdout: resultJson({ outcome: { status: 'failed' }, error: '\nfirst real line\nsecond line', model_steps: 4 }), stderr: 'stderr text' });
  const result = await runTirion(await baseInput(t, runner));
  assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: null, modelRequests: 4, exitCode: 2, reason: 'first real line' });
});

test('a non-zero exit without a result-json error uses stderr\'s first non-blank line', async (t) => {
  const runner = fakeRunner({ status: 'failed', exitCode: 1, stdout: 'garbage', stderr: '\n   \n  tirion: sign-in not found  \nmore' });
  const result = await runTirion(await baseInput(t, runner));
  assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: null, modelRequests: null, exitCode: 1, reason: 'tirion: sign-in not found' });
});

test('a non-zero exit with nothing to say is exit_<code>', async (t) => {
  for (const stderr of ['', '  \n \n', undefined]) {
    const runner = fakeRunner({ status: 'failed', exitCode: 3, stdout: '', stderr });
    const result = await runTirion(await baseInput(t, runner));
    assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: null, modelRequests: null, exitCode: 3, reason: 'exit_3' });
  }
});

test('exit 0 with stdout that is not a JSON object is result_json_unparseable', async (t) => {
  for (const stdout of ['', 'not json', '[1,2]', 'null', '42', '"text"', '{"outcome":']) {
    const result = await runTirion(await baseInput(t, fakeRunner(completed(stdout)), { schema: SCHEMA }));
    assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: null, modelRequests: null, exitCode: 0, reason: 'result_json_unparseable' }, stdout);
  }
});

test('stdout with surrounding whitespace still parses', async (t) => {
  const stdout = `\n  ${await readFixture('sceptic-result.json')}  \n`;
  const result = await runTirion(await baseInput(t, fakeRunner(completed(stdout)), { schema: SCHEMA }));
  assert.equal(result.outcome, 'ok');
});

test('exit 0 but a status other than completed is failed with the error\'s first line', async (t) => {
  const runner = fakeRunner(completed(await readFixture('status-failed.json')));
  const result = await runTirion(await baseInput(t, runner, { schema: SCHEMA }));
  assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: 0.0025, modelRequests: 1, exitCode: 0, reason: 'model refused the request' });
});

test('exit 0, not completed, no error: status_<status> or status_missing', async (t) => {
  const cases = [
    [{ outcome: { status: 'interrupted' }, final_text: '{}' }, 'status_interrupted'],
    [{ outcome: {} }, 'status_missing'],
    [{ final_text: 'hi' }, 'status_missing'],
  ];
  for (const [json, reason] of cases) {
    const result = await runTirion(await baseInput(t, fakeRunner(completed(resultJson(json)))));
    assert.deepEqual(result, { outcome: 'failed', output: null, costUsd: null, modelRequests: null, exitCode: 0, reason }, reason);
  }
});

test('a missing exit code is reported as null', async (t) => {
  const runner = fakeRunner({ status: 'completed', stdout: '', stderr: '', timedOut: true });
  const result = await runTirion(await baseInput(t, runner));
  assert.equal(result.exitCode, null);
});

test('every outcome is plain JSON with the six keys', async (t) => {
  const replies = [
    completed(await readFixture('sceptic-result.json')),
    completed(await readFixture('final-text-prose.json')),
    { status: 'failed', exitCode: 143, stdout: await readFixture('timeout-143.json'), stderr: '' },
    { status: 'failed', exitCode: 1, stdout: await readFixture('output-schema-unsupported.json'), stderr: '' },
  ];
  const outcomes = [];
  for (const reply of replies) {
    const result = await runTirion(await baseInput(t, fakeRunner(reply), { schema: SCHEMA }));
    assertResultShape(result);
    outcomes.push(result.outcome);
  }
  assert.deepEqual(outcomes, ['ok', 'schema_invalid', 'timeout', 'failed']);
});

// ---------- runTirion: misconfiguration ----------

test('the contract example: a relative tirionExe rejects', async (t) => {
  const runner = fakeRunner(completed('{}'));
  await assert.rejects(runTirion(await baseInput(t, runner, { tirionExe: 'tirion.exe' })), {
    name: 'TypeError',
    message: 'tirionExe must be an absolute path',
  });
  assert.equal(runner.calls.length, 0);
});

test('misconfiguration rejects with TypeError and never runs Tirion', async (t) => {
  const cases = {
    'role judge': { role: 'judge' },
    'issue 0': { issue: 0 },
    'hooksConfig empty': { hooksConfig: '' },
    'hooksConfig number': { hooksConfig: 1 },
    'issue string': { issue: '929' },
    'nightId missing': { nightId: undefined },
    'nightId invalid': { nightId: 'a/b' },
    'nightId too long': { nightId: 'n'.repeat(65) },
    'cwd relative': { cwd: 'wt/929' },
    'tirionExe missing': { tirionExe: undefined },
    'tirionExe number': { tirionExe: 7 },
    'prompt empty': { prompt: '' },
    'prompt missing': { prompt: undefined },
    'costCapUsd 0': { costCapUsd: 0 },
    'costCapUsd negative': { costCapUsd: -1 },
    'costCapUsd Infinity': { costCapUsd: Infinity },
    'costCapUsd NaN': { costCapUsd: Number.NaN },
    'costCapUsd string': { costCapUsd: '0.5' },
    'costCapUsd missing': { costCapUsd: undefined },
    'schema string': { schema: 'object' },
    'schema number': { schema: 42 },
    'runner without run': { runner: {} },
    'runner run not a function': { runner: { run: 'go' } },
    'timeoutSec 0': { timeoutSec: 0 },
    'maxRequests fraction': { maxRequests: 2.5 },
    'model empty': { model: '' },
    'outputSchemaFile relative': { outputSchemaFile: 'sceptic.schema.json' },
    'denyTools string': { denyTools: 'shell' },
  };
  for (const [name, override] of Object.entries(cases)) {
    await t.test(name, async () => {
      const runner = fakeRunner(completed('{}'));
      const input = { ...(await baseInput(t, runner)), ...override };
      if (!('runner' in override)) input.runner = runner;
      await assert.rejects(runTirion(input), TypeError);
      assert.equal(runner.calls.length, 0);
    });
  }
});
