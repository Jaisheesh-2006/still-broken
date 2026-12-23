const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz().diff() in days does not depend on the local zone', () => {
  dayjs.tz.setDefault('America/New_York');

  // The issue's own call.
  const startDate = dayjs.tz('2020-10-01');
  const endDate = dayjs.tz('2020-10-30');
  assert.equal(startDate.toISOString(), '2020-10-01T04:00:00.000Z');
  assert.equal(endDate.toISOString(), '2020-10-30T04:00:00.000Z');
  assert.equal(endDate.diff(startDate, 'day'), 29);

  // The same 29-day span, one day later, so that a local zone which changes its
  // clock on 1 Nov 2020 sits between the dates: the result must still be 29.
  const shiftedStart = dayjs.tz('2020-10-31');
  const shiftedEnd = dayjs.tz('2020-11-29');
  assert.equal(shiftedEnd.diff(shiftedStart, 'day'), 29);

  dayjs.tz.setDefault();
});
