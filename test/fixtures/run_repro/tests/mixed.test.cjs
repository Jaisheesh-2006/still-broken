const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('good', () => {
  assert.ok(true);
});

test('bad', () => {
  assert.strictEqual(1, 2);
});

test.skip('skipped');

test.todo('later');
