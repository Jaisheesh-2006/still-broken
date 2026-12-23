const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('daysInMonth() is 30 for April with and without an explicit timezone', () => {
  const april = new Date(2020, 3, 15, 12);
  assert.equal(dayjs(april).tz().daysInMonth(), 30);
  assert.equal(dayjs(april).tz('America/New_York').daysInMonth(), 30);
});
