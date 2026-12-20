const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('daysInMonth() with a timezone returns 30 for April', () => {
  assert.equal(dayjs(new Date(2020, 3, 1)).tz('Asia/Tokyo').daysInMonth(), 30);
});
