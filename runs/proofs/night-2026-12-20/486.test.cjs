const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(null) is equivalent to new Date(null), i.e. 1970-01-01T00:00:00.000', () => {
  assert.equal(dayjs(null).format('YYYY-MM-DDTHH:mm:ss.SSS'), '1970-01-01T00:00:00.000');
});
