const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('setting minute on a Europe/Dublin tz instance keeps the hour', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2023-03-23T10:23:09Z') });
  const fmt = 'YYYY-MM-DDTHH:mm:ssZ[Z]';
  let testTime = dayjs().tz('Europe/Dublin');
  assert.equal(testTime.format(fmt), '2023-03-23T10:23:09+00:00Z');
  testTime = testTime.minute(0);
  assert.equal(testTime.format(fmt), '2023-03-23T10:00:09+00:00Z');
});
