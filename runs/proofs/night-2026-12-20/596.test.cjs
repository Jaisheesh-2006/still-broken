const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("0001-01-01") should be Jan 01 0001', () => {
  assert.equal(dayjs('0001-01-01').format('MMM DD YYYY'), 'Jan 01 0001');
});
