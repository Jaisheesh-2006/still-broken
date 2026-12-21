const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz with default timezone keeps the same day for endOf("day") and startOf("day")', () => {
  dayjs.tz.setDefault('America/Los_Angeles');
  assert.equal(
    dayjs.tz('2020-01-08T23:05:05-08:00').endOf('day').format(),
    '2020-01-08T23:59:59-08:00'
  );
  assert.equal(
    dayjs.tz('2020-01-08T23:05:05-08:00').startOf('day').format(),
    '2020-01-08T00:00:00-08:00'
  );
});
