const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('Europe/London conversion of 2020-11-06T19:27:08Z keeps the instant', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-11-06T19:27:08Z') });
  const value = '2020-11-06T19:27:08Z';
  const converted = dayjs(value).tz('Europe/London').locale('en');
  assert.equal(converted.format('DD MMM, HH:mm a'), '06 Nov, 19:27 pm');
  assert.equal(converted.valueOf(), dayjs(value).valueOf());
  assert.equal(converted.utcOffset(), 0);
});
