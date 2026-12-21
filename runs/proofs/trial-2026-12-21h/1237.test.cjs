const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('dayjs parses years 0000 and 0001 without mapping them to 1900 and 1901', () => {
  assert.equal(dayjs('0001-01-01', 'YYYY-MM-DD').year(), 1);
  assert.equal(dayjs('0000-01-01', 'YYYY-MM-DD').year(), 0);
});
