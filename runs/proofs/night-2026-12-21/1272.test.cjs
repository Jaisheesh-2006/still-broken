const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('daysInMonth() is right for a April date with a timezone', () => {
  const base = dayjs(new Date(2020, 3, 1));
  assert.equal(base.tz().daysInMonth(), 30);

  const ny = base.tz('America/New_York');
  // The Date is built in the host zone, so the New York month is April or March.
  const expected = ny.format('YYYY-MM') === '2020-04' ? 30 : 31;
  assert.equal(ny.daysInMonth(), expected);
});
