const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('minute(0) in a time zone changes only the minute', () => {
  const fmt = 'YYYY-MM-DDTHH:mm:ssZ[Z]';
  let testTime = dayjs('2023-03-23T10:23:09Z').tz('Europe/Dublin');
  assert.equal(testTime.format(fmt), '2023-03-23T10:23:09+00:00Z');
  testTime = testTime.minute(0);
  assert.equal(testTime.format(fmt), '2023-03-23T10:00:09+00:00Z');
});
