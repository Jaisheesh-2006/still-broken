const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz date keeps the day of month when adding 3 months', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-07-03T15:00:00Z') });
  dayjs.tz.setDefault('Australia/Sydney');

  const today = dayjs().tz();
  assert.equal(today.format('YYYY-MM-DD'), '2021-07-04');

  const added = today.add(3, 'month');
  assert.equal(added.date(), 4);
  assert.equal(added.month(), 9);
  assert.equal(added.format('YYYY-MM-DD'), '2021-10-04');
});
