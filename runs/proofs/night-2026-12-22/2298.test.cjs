const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('dayjs.tz keeps the instant for a date in year 0001', () => {
  dayjs.tz.setDefault('America/Toronto');
  const minDate = '0001-01-01T00:00:00.000Z';
  const val1 = dayjs.tz(dayjs(minDate));
  assert.equal(val1.toISOString(), minDate);
});
