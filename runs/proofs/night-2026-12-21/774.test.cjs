const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(\'cat-1\').isValid() should return false', () => {
  const result = dayjs('cat-1').isValid();
  assert.equal(result, false);
});
