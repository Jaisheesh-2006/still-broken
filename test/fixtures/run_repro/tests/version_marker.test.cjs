const { test } = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('talks to the 1.2.3 build', () => {
  assert.strictEqual(dayjs.marker, '1.2.3');
});
