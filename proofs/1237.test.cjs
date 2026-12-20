const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("0001-01-01", "YYYY-MM-DD") parses year 1, not 1901', () => {
  assert.equal(dayjs('0001-01-01', 'YYYY-MM-DD').year(), 1);
});
