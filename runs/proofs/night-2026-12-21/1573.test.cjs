const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf("month") on a Europe/Berlin tz date keeps the timezone in toDate()', () => {
  const start = dayjs.tz('2020-11-02T00:00:00', 'Europe/Berlin').startOf('month');
  assert.deepEqual(start.toDate(), new Date('2020-10-31T23:00:00.000Z'));
});
