const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(null) causes no problem', () => {
  let result;
  assert.doesNotThrow(() => {
    result = dayjs(null);
  });
  assert.equal(dayjs.isDayjs(result), true);
  assert.equal(result.isValid(), false);
});
