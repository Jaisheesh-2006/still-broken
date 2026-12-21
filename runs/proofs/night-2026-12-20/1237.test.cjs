const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs parses years 0000 and 0001 correctly', () => {
  assert.equal(dayjs('0001-01-01', 'YYYY-MM-DD').year(), 1);
  assert.equal(dayjs('0000-01-01', 'YYYY-MM-DD').year(), 0);
});
