const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz add 3 months keeps the 4th of the month', () => {
  dayjs.tz.setDefault('Australia/Sydney');

  [
    '2021-07-03T14:00:00Z',
    '2021-07-03T15:30:00Z',
    '2021-07-03T20:00:00Z',
    '2021-07-04T00:00:00Z',
    '2021-07-04T02:00:00Z',
    '2021-07-04T13:59:00Z',
  ].forEach((instant) => {
    const today = dayjs(instant).tz();
    assert.equal(today.format('YYYY-MM-DD'), '2021-07-04');

    const later = today.add(3, 'month');
    assert.equal(later.date(), 4);
    assert.equal(later.format('YYYY-MM-DD'), '2021-10-04');
  });
});
