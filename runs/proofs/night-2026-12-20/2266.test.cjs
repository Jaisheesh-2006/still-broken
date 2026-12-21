const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('setting minute on a tz instance changes only the minute', () => {
  let testTime = dayjs('2023-03-23T10:23:09Z').tz('America/New_York');
  assert.equal(testTime.format('YYYY-MM-DDTHH:mm:ssZ[Z]'), '2023-03-23T06:23:09-04:00Z');
  testTime = testTime.minute(0);
  assert.equal(testTime.format('YYYY-MM-DDTHH:mm:ssZ[Z]'), '2023-03-23T06:00:09-04:00Z');
});
