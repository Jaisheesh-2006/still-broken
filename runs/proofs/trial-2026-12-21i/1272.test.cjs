const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

test('daysInMonth() is 30 for April 2020 with and without an explicit timezone', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-15T12:00:00Z') });
  dayjs.extend(utc);
  dayjs.extend(timezone);

  assert.equal(dayjs(new Date(2020, 3, 1)).tz().daysInMonth(), 30);
  assert.equal(dayjs(new Date(2020, 3, 1)).tz('America/New_York').daysInMonth(), 30);
});
