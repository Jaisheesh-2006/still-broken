const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz honours the offset in the date string', () => {
  assert.equal(
    dayjs.tz('2021-06-28T00:00:00+02:00', 'Europe/Berlin').format(),
    '2021-06-28T00:00:00+02:00'
  );
});
