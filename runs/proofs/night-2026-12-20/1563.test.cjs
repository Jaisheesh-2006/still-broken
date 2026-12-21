const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('add(3, month) on a tz() date gives the 4th of October', () => {
  dayjs.tz.setDefault('Australia/Sydney');

  const today = dayjs('2021-07-04T02:00:00Z').tz();
  assert.equal(today.date(), 4);
  assert.equal(today.format('MMMM'), 'July');
  assert.equal(today.year(), 2021);

  const later = today.add(3, 'month');
  assert.equal(later.date(), 4);
  assert.equal(later.format('MMMM'), 'October');
  assert.equal(later.year(), 2021);
});
