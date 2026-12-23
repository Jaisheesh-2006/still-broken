const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf("month") on a New_York timezoned date is not an Invalid date', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-03-15T12:00:00Z') });

  const date = dayjs().tz('America/New_York').startOf('month');

  assert.doesNotMatch(date.format(), /invalid date/i);
  assert.ok(date.isValid());
});
