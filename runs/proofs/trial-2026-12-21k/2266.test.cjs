const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('minute(0) on a Europe/Dublin tz instance changes only the minute', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2023-03-23T10:23:09Z') });
  const format = 'YYYY-MM-DDTHH:mm:ssZ[Z]';
  let testTime = dayjs().tz('Europe/Dublin');
  assert.equal(testTime.format(format), '2023-03-23T10:23:09+00:00Z');
  testTime = testTime.minute(0);
  assert.equal(testTime.format(format), '2023-03-23T10:00:09+00:00Z');
});
