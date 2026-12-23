const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('dayjs.tz honours the offset written in the date string', () => {
  const result = dayjs.tz('2021-06-28T00:00:00+02:00', 'Europe/Berlin').format();
  assert.equal(result, '2021-06-28T00:00:00+02:00');
});
