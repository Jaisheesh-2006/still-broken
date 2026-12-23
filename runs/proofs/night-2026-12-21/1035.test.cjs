const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('issue 1035: with the clock in the 12AM hour, the converted day is Wednesday', () => {
  // 12:52 AM Pacific (PDT) on 2020-09-09 is 07:52 UTC
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-09-09T07:52:00Z') });

  const result = dayjs
    .tz(
      dayjs().format('YYYY-MM-DD HH:mm'),
      'America/Los_Angeles'
    )
    .day(2)
    .hour(23)
    .minute(1)
    .tz('America/Chicago')
    .format('dddd h:mm A [America/Chicago]');

  assert.equal(result.split(' ')[0], 'Wednesday');
});
