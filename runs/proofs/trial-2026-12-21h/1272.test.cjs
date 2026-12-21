const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

test('daysInMonth() is 30 for April with and without an explicit timezone', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-15T12:00:00Z') });
  // The 1.9.7 timezone plugin reads today's offset on extend, so extend while frozen in winter.
  dayjs.extend(utc);
  dayjs.extend(timezone);
  // Noon keeps the instant in April 1 for both America/New_York and UTC hosts.
  const date = new Date(2020, 3, 1, 12);
  assert.equal(dayjs(date).tz().daysInMonth(), 30);
  assert.equal(dayjs(date).tz('America/New_York').daysInMonth(), 30);
});
