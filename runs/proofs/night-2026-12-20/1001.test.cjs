const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz(...).set hour/minute on a DST-change day matches moment-timezone', () => {
  const timezone = 'America/Vancouver';
  const currentDate = new Date('2020-03-08T12:00-07:00');
  const nowDayJs = dayjs(currentDate);
  assert.equal(nowDayJs.valueOf(), 1583694000000);

  const plainDate = currentDate.toISOString().slice(0, 10);
  const dlDayJs = dayjs.tz(plainDate, timezone).set('hour', 12).set('minute', 30);
  assert.equal(dlDayJs.format(), '2020-03-08T12:30:00-07:00');
});
