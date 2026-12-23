const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('tz().isSame(..., "day") compares the whole day of that time zone', () => {
  assert.strictEqual(
    dayjs('2020-10-13T03:30:00.000Z').isSame('2020-10-12T04:53:43.427Z', 'day'),
    false
  );
  assert.strictEqual(
    dayjs('2020-10-13T03:30:00.000Z').tz('UTC').isSame('2020-10-12T04:53:43.427Z', 'day'),
    false
  );

  // 2020-11-01 in New York starts at 04:00Z (EDT) and the clock moves back at 06:00Z.
  // 12:00Z is 07:00 EST and 04:30Z is 00:30 EDT: the same New York day.
  const ny = dayjs('2020-11-01T12:00:00.000Z').tz('America/New_York');
  assert.strictEqual(ny.isSame('2020-11-01T04:30:00.000Z', 'day'), true);
});
