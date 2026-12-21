const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz keeps the date time of a string carrying the same offset', () => {
  assert.equal(
    dayjs.tz('2020-11-24T02:55:43+09:00', 'Asia/Tokyo').format(),
    '2020-11-24T02:55:43+09:00'
  );
});
