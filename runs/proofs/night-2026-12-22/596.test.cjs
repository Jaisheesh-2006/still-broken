const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("0001-01-01") is Jan 01 0001, not Jan 01 1901', () => {
  const text = dayjs('0001-01-01').toDate().toDateString();
  assert.ok(text.endsWith('Jan 01 0001'), text);
});
