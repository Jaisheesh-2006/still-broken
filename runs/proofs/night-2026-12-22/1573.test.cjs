const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf("month") on a Europe/Berlin tz date keeps the timezone while DST is on', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-08-15T12:00:00Z') });
  const start = dayjs.tz('2020-11-02T00:00:00', 'Europe/Berlin').startOf('month');
  assert.equal(start.toDate().toISOString(), '2020-10-31T23:00:00.000Z');
  assert.equal(start.valueOf(), new Date('2020-10-31T23:00:00.000Z').getTime());
});
