const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('issue 1035: tz conversion from a 12AM-hour local time lands on Wednesday', () => {
  const result = dayjs
    .tz('2020-09-09 00:30', 'America/Los_Angeles')
    .day(2)
    .hour(23)
    .minute(1)
    .tz('America/Chicago')
    .format('dddd');

  assert.equal(result, 'Wednesday');
});
