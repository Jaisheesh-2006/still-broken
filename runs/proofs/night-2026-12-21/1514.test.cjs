const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(null) causes no problem and yields null', () => {
  assert.equal(dayjs(null).toJSON(), null);
});
