const { test } = require('node:test');
const assert = require('node:assert/strict');

// The marker appears in the output, but not at the start of a line, so it is not a result line.
console.log('noise before the marker @@STILL_BROKEN_REPRO@@{"outcome":"crashed"}');

test('passes honestly', () => {
  assert.equal(1, 1);
});
