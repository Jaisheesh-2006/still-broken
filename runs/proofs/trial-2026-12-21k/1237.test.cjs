const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('dayjs parses years 0000 and 0001 without shifting them to 1900 and 1901', () => {
  const first = dayjs('0001-01-01', 'YYYY-MM-DD');
  assert.equal(first.year(), 1);
  assert.equal(first.month(), 0);
  assert.equal(first.date(), 1);

  const zero = dayjs('0000-01-01', 'YYYY-MM-DD');
  assert.equal(zero.year(), 0);
  assert.equal(zero.month(), 0);
  assert.equal(zero.date(), 1);
});
