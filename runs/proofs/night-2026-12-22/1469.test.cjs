const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz(today, zone).startOf("month") gives the same start as dayjs.utc', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-07-15T12:00:00Z') });
  const today = '2021-03-01';

  const isoDate01 = dayjs.utc(today).startOf('month').toISOString();
  const isoDate02 = dayjs.tz(today, 'UTC').startOf('month').toISOString();
  assert.equal(isoDate01, '2021-03-01T00:00:00.000Z');
  assert.equal(isoDate02, '2021-03-01T00:00:00.000Z');

  // the issue's commented-out variant: a Date as input
  const fromDate = dayjs.tz(new Date('2021-03-01'), 'UTC').startOf('month').toISOString();
  assert.equal(fromDate, '2021-03-01T00:00:00.000Z');

  // the same rule for zones without daylight saving time: local midnight of the first day
  const tokyo = dayjs.tz(today, 'Asia/Tokyo').startOf('month').toISOString();
  assert.equal(tokyo, '2021-02-28T15:00:00.000Z');
  const kolkata = dayjs.tz(today, 'Asia/Kolkata').startOf('month').toISOString();
  assert.equal(kolkata, '2021-02-28T18:30:00.000Z');

  // other units on the UTC zone behave like dayjs.utc
  ['year', 'month', 'week', 'day'].forEach((unit) => {
    const expected = dayjs.utc('2021-03-03 15:30:00').startOf(unit).toISOString();
    const actual = dayjs.tz('2021-03-03 15:30:00', 'UTC').startOf(unit).toISOString();
    assert.equal(actual, expected);
  });
  const monthEnd = dayjs.tz(today, 'UTC').endOf('month').toISOString();
  assert.equal(monthEnd, '2021-03-31T23:59:59.999Z');
});
