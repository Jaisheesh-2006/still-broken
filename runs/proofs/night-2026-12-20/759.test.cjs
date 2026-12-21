const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('format SSS from a Date object matches dayjs built from unix milliseconds, not 000', () => {
  const fromNumber = dayjs(1575441029123);
  const fromDate = dayjs(new Date(1575441029123));
  assert.notEqual(fromDate.format('SSS'), '000');
  assert.equal(fromDate.format('SSS'), fromNumber.format('SSS'));
  assert.equal(fromDate.millisecond(), fromNumber.millisecond());
  assert.equal(fromDate.valueOf(), 1575441029123);
});
