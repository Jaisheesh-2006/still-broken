const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

// dayjs 1.9.7 reads the local UTC offset from the clock when the timezone plugin loads,
// so freeze the clock in winter (EST) before extending.
test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-15T12:00:00Z') });
dayjs.extend(utc);
dayjs.extend(timezone);

test('daysInMonth() is right from April through October with a named timezone', () => {
  assert.equal(dayjs(new Date(2020, 3, 1)).tz().daysInMonth(), 30);
  // noon keeps the instant on the 1st in New York whatever the machine zone is
  const expected = [30, 31, 30, 31, 31, 30, 31];
  expected.forEach((days, i) => {
    const date = new Date(2020, i + 3, 1, 12);
    assert.equal(dayjs(date).tz('America/New_York').daysInMonth(), days);
  });
});
