const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('issue 1219: converting to Europe/London keeps 19:27', () => {
  const result = dayjs('2020-11-06T19:27:08Z')
    .tz('Europe/London')
    .locale('en')
    .format('DD MMM, HH:mm a');
  assert.equal(result, '06 Nov, 19:27 pm');
});
