const test = require('node:test');
const assert = require('node:assert/strict');

test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-07-04T02:00:00Z') });

const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('tz add(3, month) keeps the day of month (4th of July -> 4th of October)', () => {
  dayjs.tz.setDefault('Australia/Sydney');

  const today = dayjs().tz();
  assert.equal(today.format('YYYY-MM-DD'), '2021-07-04');

  const later = today.add(3, 'month');
  assert.equal(later.date(), 4);
  assert.equal(later.month(), 9);
  assert.equal(later.format('YYYY-MM-DD'), '2021-10-04');
});
