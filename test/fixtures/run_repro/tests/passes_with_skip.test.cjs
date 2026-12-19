const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('runs', () => {
  assert.ok(true);
});

test.skip('not run');
