const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('add(1, month) on a dayjs.tz date keeps the day of the month', () => {
  dayjs.tz.setDefault('UTC');

  const result = dayjs.tz('2024-01-15').add(1, 'month').toISOString();

  assert.equal(result, '2024-02-15T00:00:00.000Z');
});
