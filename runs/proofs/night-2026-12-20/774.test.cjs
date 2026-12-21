const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("cat-1").isValid() should return false', () => {
  assert.strictEqual(dayjs("cat-1").isValid(), false);
});
