const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz honors the Z suffix of a UTC timestamp', () => {
  assert.equal(
    dayjs.tz('2020-12-14 19:58:00.000Z', 'America/New_York').format(),
    '2020-12-14T14:58:00-05:00'
  );
});
