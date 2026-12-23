const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz honours the Z suffix of a UTC timestamp', () => {
  const result = dayjs.tz('2020-12-14 19:58:00.000Z', 'America/New_York').format();
  assert.equal(result, '2020-12-14T14:58:00-05:00');
});
