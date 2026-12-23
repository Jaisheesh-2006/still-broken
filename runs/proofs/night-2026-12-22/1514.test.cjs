const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(null) is accepted and returns a Dayjs object', () => {
  assert.equal(dayjs.isDayjs(dayjs(null)), true);
});
