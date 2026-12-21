const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('daysInMonth() is 30 for April with and without an explicit timezone', () => {
  // Noon on 1 April 2020 keeps the instant in April in both America/New_York and UTC.
  const date = new Date(2020, 3, 1, 12);
  assert.equal(dayjs(date).tz().daysInMonth(), 30);
  assert.equal(dayjs(date).tz('America/New_York').daysInMonth(), 30);
});
