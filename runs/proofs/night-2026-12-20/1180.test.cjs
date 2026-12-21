const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz() uses the offset of the date itself, not the current offset', () => {
  // August 1st is summer time in Europe/Paris, whatever the season is when the test runs.
  assert.equal(
    dayjs.tz('2020-08-01', 'Europe/Paris').tz('Europe/Paris').format(),
    '2020-08-01T00:00:00+02:00'
  );
  // A winter date, so the buggy "current offset" result is wrong in either season.
  assert.equal(
    dayjs.tz('2020-01-01', 'Europe/Paris').tz('Europe/Paris').format(),
    '2020-01-01T00:00:00+01:00'
  );
});
