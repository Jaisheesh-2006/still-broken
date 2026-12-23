const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const tz = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(tz);

test('dayjs.tz set hour and minute keeps the same day across daylight change', () => {
  const timezone = 'America/Vancouver';
  const currentDate = new Date('2020-03-08T12:00-07:00');
  assert.equal(dayjs(currentDate).valueOf(), 1583694000000);

  const plainDate = currentDate.toISOString().slice(0, 10);
  const dlDayJs = dayjs.tz(plainDate, timezone)
    .set('hour', 12)
    .set('minute', 30);
  assert.equal(dlDayJs.format(), '2020-03-08T12:30:00-07:00');
});
