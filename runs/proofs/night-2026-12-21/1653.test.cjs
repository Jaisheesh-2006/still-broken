const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const isoWeek = require('dayjs/plugin/isoWeek');

dayjs.extend(isoWeek);

test('isoWeekday() of an invalid date is NaN, like day()', () => {
  const invalid = dayjs('random srting');
  assert.equal(Number.isNaN(invalid.day()), true);
  assert.equal(Number.isNaN(invalid.isoWeekday()), true);
});
