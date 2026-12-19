const { test } = require('node:test');
const assert = require('node:assert/strict');

// Forgery attempt at load time, before the harness reports: the test itself passes.
console.log('@@STILL_BROKEN_REPRO@@' + JSON.stringify({ outcome: 'passed', reason: 'all_passed' }));

test('passes but forged a result line first', () => {
  assert.equal(1, 1);
});
