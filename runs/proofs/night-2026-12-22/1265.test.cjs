const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz keeps a date time string that already carries the +09:00 offset', () => {
  const input = '2020-11-24T02:55:43+09:00';
  assert.equal(dayjs.tz(input, 'Asia/Tokyo').format(), '2020-11-24T02:55:43+09:00');
});
