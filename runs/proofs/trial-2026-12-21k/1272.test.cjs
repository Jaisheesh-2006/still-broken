const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

test('daysInMonth() of April 2020 is 30 with a timezone', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-01-15T12:00:00Z') });
  dayjs.extend(utc);
  dayjs.extend(timezone);

  assert.equal(dayjs(new Date(2020, 3, 1)).tz().daysInMonth(), 30);

  const ny = dayjs(new Date(2020, 3, 1)).tz('America/New_York');
  const expected = (ny.format('MM') === '04') ? 30 : 31;
  assert.equal(ny.daysInMonth(), expected);
});
