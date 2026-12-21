const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz date plus 3 months stays on the 4th of the month', () => {
  dayjs.tz.setDefault('Australia/Sydney');

  [
    '2021-07-03T14:30:00Z',
    '2021-07-03T20:00:00Z',
    '2021-07-04T02:00:00Z',
    '2021-07-04T08:00:00Z',
    '2021-07-04T13:30:00Z',
  ].forEach((instant) => {
    const today = dayjs(instant).tz();
    assert.equal(today.date(), 4);
    assert.equal(today.month(), 6);
    assert.equal(today.year(), 2021);

    const later = today.add(3, 'month');
    assert.equal(later.date(), 4);
    assert.equal(later.month(), 9);
    assert.equal(later.year(), 2021);
  });
});
