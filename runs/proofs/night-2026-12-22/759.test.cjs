const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('milliseconds of the Date for 1575441029123 survive a format and parse round trip', () => {
  const fromDate = dayjs(new Date(1575441029123));
  const fromNumber = dayjs(1575441029123);
  assert.equal(fromDate.format('SSS'), '123');
  assert.equal(fromDate.format('SSS'), fromNumber.format('SSS'));

  const text = fromDate.format('YYYY-MM-DD HH:mm:ss.SSS');
  const reparsed = dayjs(text);
  assert.equal(reparsed.format('SSS'), '123');
  assert.equal(reparsed.millisecond(), 123);
  assert.equal(reparsed.valueOf(), 1575441029123);

  const twoDigits = dayjs(text.slice(0, -1));
  assert.equal(twoDigits.format('SSS'), '120');
  assert.equal(twoDigits.valueOf(), 1575441029120);

  const oneDigit = dayjs(text.slice(0, -2));
  assert.equal(oneDigit.format('SSS'), '100');
  assert.equal(oneDigit.valueOf(), 1575441029100);
});
