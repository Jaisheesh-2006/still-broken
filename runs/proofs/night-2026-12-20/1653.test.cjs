const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/isoWeek'));

test("dayjs('random srting').isoWeekday() returns NaN like day()", () => {
  assert.equal(dayjs('random srting').day(), NaN);
  assert.equal(dayjs('random srting').isoWeekday(), NaN);
});
