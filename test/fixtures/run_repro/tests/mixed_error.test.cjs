const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('assertion one', () => {
  assert.equal(1, 2);
});

test('type problem', () => {
  throw new TypeError('second failure is not an assertion');
});

test('fine', () => {
  assert.ok(true);
});
