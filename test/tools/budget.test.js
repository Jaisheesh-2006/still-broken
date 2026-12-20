import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetStop, requestsFromLog, requestsIn, requestsTag } from '../../src/tools/budget.js';

test('requestsTag formats non-negative integers', () => {
  assert.equal(requestsTag(3), ' [requests 3]');
  assert.equal(requestsTag(0), ' [requests 0]');
});

test('requestsTag is empty for anything else', () => {
  for (const v of [null, undefined, -1, 1.5, NaN, '3']) {
    assert.equal(requestsTag(v), '', String(v));
  }
});

test('requestsIn reads the tag from a log line', () => {
  assert.equal(
    requestsIn('2026-12-21T01:00:00Z  #929  reproducer  written attempt 1 [requests 7]  $0.2100'),
    7,
  );
});

test('requestsIn is 0 without a tag', () => {
  assert.equal(requestsIn('no tag here'), 0);
  assert.equal(requestsIn(''), 0);
});

test('requestsIn uses the first tag only', () => {
  assert.equal(requestsIn('a [requests 2] b [requests 9]'), 2);
});

test('requestsFromLog sums every line', () => {
  assert.equal(requestsFromLog('a [requests 2]  $0.1\nb  $0\nc [requests 5]  $0.2\n'), 7);
});

test('requestsFromLog of empty text is 0', () => {
  assert.equal(requestsFromLog(''), 0);
});

test('budgetStop stops on cost', () => {
  assert.deepEqual(budgetStop({ spentUsd: 5.01, limitUsd: 5, requests: 10 }), {
    stop: true,
    reason: 'cost',
    summary: 'cost $5.0100 reached the budget $5.0000',
  });
});

test('budgetStop stops when cost equals the limit', () => {
  const r = budgetStop({ spentUsd: 5, limitUsd: 5 });
  assert.equal(r.stop, true);
  assert.equal(r.reason, 'cost');
});

test('budgetStop stops on requests', () => {
  assert.deepEqual(budgetStop({ spentUsd: 1, limitUsd: 5, requests: 400, maxRequests: 400 }), {
    stop: true,
    reason: 'requests',
    summary: 'requests 400 reached the limit 400',
  });
});

test('budgetStop checks cost first when both are reached', () => {
  const r = budgetStop({ spentUsd: 9, limitUsd: 5, requests: 400, maxRequests: 400 });
  assert.equal(r.reason, 'cost');
});

test('budgetStop is within budget', () => {
  assert.deepEqual(budgetStop({ spentUsd: 1, limitUsd: 5, requests: 3 }), {
    stop: false,
    reason: null,
    summary: 'within budget: $1.0000 of $5.0000, 3 requests',
  });
});

test('budgetStop within budget with a request limit', () => {
  assert.deepEqual(budgetStop({ spentUsd: 0, limitUsd: 5, requests: 3, maxRequests: 10 }), {
    stop: false,
    reason: null,
    summary: 'within budget: $0.0000 of $5.0000, 3 requests of 10',
  });
});

test('budgetStop ignores requests without a limit', () => {
  const r = budgetStop({ spentUsd: 0, limitUsd: 5, requests: 100000, maxRequests: null });
  assert.equal(r.stop, false);
});

test('budgetStop throws TypeError outside the ranges', () => {
  const bad = [
    { spentUsd: -1, limitUsd: 5 },
    { spentUsd: NaN, limitUsd: 5 },
    { spentUsd: Infinity, limitUsd: 5 },
    { spentUsd: 1, limitUsd: 0 },
    { spentUsd: 1, limitUsd: -2 },
    { spentUsd: 1, limitUsd: NaN },
    { spentUsd: 1, limitUsd: 5, requests: -1 },
    { spentUsd: 1, limitUsd: 5, requests: 1.5 },
    { spentUsd: 1, limitUsd: 5, maxRequests: 0 },
    { spentUsd: 1, limitUsd: 5, maxRequests: 2.5 },
    { spentUsd: '1', limitUsd: 5 },
  ];
  for (const input of bad) {
    assert.throws(() => budgetStop(input), TypeError, JSON.stringify(input));
  }
});
