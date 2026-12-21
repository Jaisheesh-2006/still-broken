const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz diff in days does not depend on the local time zone', () => {
  dayjs.tz.setDefault('America/New_York');

  const startDate = dayjs.tz('2020-10-01');
  const endDate = dayjs.tz('2020-10-30');

  assert.equal(startDate.toISOString(), '2020-10-01T04:00:00.000Z');
  assert.equal(endDate.toISOString(), '2020-10-30T04:00:00.000Z');
  assert.equal(endDate.diff(startDate, 'day'), 29);

  // Same kind of range in a zone without DST, spanning the dates where the
  // local zone (America/New_York) changes its offset: result must stay the same.
  const tokyoStart = dayjs.tz('2020-10-01', 'Asia/Tokyo');
  const tokyoEnd = dayjs.tz('2020-11-30', 'Asia/Tokyo');
  assert.equal(tokyoEnd.diff(tokyoStart, 'day'), 60);

  const springStart = dayjs.tz('2020-03-01', 'Asia/Tokyo');
  const springEnd = dayjs.tz('2020-03-30', 'Asia/Tokyo');
  assert.equal(springEnd.diff(springStart, 'day'), 29);
});
