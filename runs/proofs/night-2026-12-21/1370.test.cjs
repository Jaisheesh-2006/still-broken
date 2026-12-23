const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

test('tz() on a New York object keeps the DST offset -04:00 on 2020-10-30', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-15T12:00:00Z') });
  // The plugin reads the clock when it is extended, so extend it with the clock
  // frozen on a standard-time date, after DST ended on Nov 1st.
  dayjs.extend(utc);
  dayjs.extend(timezone);

  const zone = 'America/New_York';
  const text = '2020-10-30 14:00:00';
  const expected = '2020-10-30T14:00:00-04:00';

  assert.equal(dayjs.tz(text, zone).format(), expected);
  assert.equal(dayjs.tz(text, zone).tz(zone).format(), expected);
  assert.equal(dayjs(dayjs.tz(text, zone)).tz(zone).format(), expected);
  // The host zone decides the wall time here, but the offset must still be -04:00.
  assert.ok(dayjs(text).tz(zone).format().endsWith('-04:00'));
});
