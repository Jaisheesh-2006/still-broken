const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz() keeps the Europe/Paris offset of 2020-08-01 when run in winter', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-15T12:00:00Z') });
  const result = dayjs('2020-08-01', 'Europe/Paris').tz('Europe/Paris');
  // August 1st has a 2h offset (GMT+2) for Europe/Paris, whatever the date of today is.
  assert.equal(result.format('Z'), '+02:00');
});
