const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('minute(0) in a time zone changes only the minute', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2023-03-23T10:23:09Z') });
  const fmt = 'YYYY-MM-DDTHH:mm:ssZ[Z]';

  const testTime = dayjs().tz('Europe/Dublin');
  assert.equal(testTime.format(fmt), '2023-03-23T10:23:09+00:00Z');
  assert.equal(testTime.minute(0).format(fmt), '2023-03-23T10:00:09+00:00Z');

  // Same rule in summer, when the process zone offset differs from the issue's March date.
  test.mock.timers.reset();
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2023-07-23T10:23:09Z') });
  const summer = dayjs().tz('Europe/Dublin');
  assert.equal(summer.format(fmt), '2023-07-23T11:23:09+01:00Z');
  assert.equal(summer.minute(0).format(fmt), '2023-07-23T11:00:09+01:00Z');
});
