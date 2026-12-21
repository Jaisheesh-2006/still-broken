const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('daysInMonth() returns 30 for April 2020 with and without an explicit timezone', () => {
  assert.strictEqual(dayjs(new Date(2020, 3, 1)).tz().daysInMonth(), 30);
  assert.strictEqual(dayjs(new Date(2020, 3, 1)).tz('America/New_York').daysInMonth(), 30);
});
