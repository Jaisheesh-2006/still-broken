const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz(...).startOf("month") matches dayjs.utc(...).startOf("month")', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-04-15T12:00:00Z') });
  const today = '2021-03-01';
  const isoDate01 = dayjs.utc(today).startOf('month').toISOString();
  const isoDate02 = dayjs.tz(today, 'UTC').startOf('month').toISOString();
  assert.equal(isoDate01, '2021-03-01T00:00:00.000Z');
  assert.equal(isoDate02, '2021-03-01T00:00:00.000Z');

  const fromDate = dayjs.tz(new Date('2021-03-01'), 'UTC').startOf('month').toISOString();
  assert.equal(fromDate, '2021-03-01T00:00:00.000Z');

  const lateMonth = dayjs.tz('2021-03-31 12:00:00', 'UTC').startOf('month').toISOString();
  assert.equal(lateMonth, '2021-03-01T00:00:00.000Z');

  const monthEnd = dayjs.tz('2021-03-01', 'UTC').endOf('month').toISOString();
  assert.equal(monthEnd, '2021-03-31T23:59:59.999Z');

  // New York is UTC-5 on 2021-03-01 (before DST starts on 2021-03-14)
  const ny = dayjs.tz('2021-03-31 12:00:00', 'America/New_York').startOf('month');
  assert.equal(ny.toISOString(), '2021-03-01T05:00:00.000Z');
});
