const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const isoWeek = require('dayjs/plugin/isoWeek');

dayjs.extend(isoWeek);

test('isoWeekday() of dayjs("random srting") is NaN, not 7', () => {
  assert.equal(dayjs('random srting').day(), NaN);
  assert.equal(dayjs('random srting').isoWeekday(), NaN);
});
