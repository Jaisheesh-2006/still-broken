const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz() to the same timezone keeps the offset', () => {
  assert.equal(
    dayjs.tz('2021-01-01', 'Europe/Madrid').format(),
    '2021-01-01T00:00:00+01:00'
  );
  assert.equal(
    dayjs.tz('2021-01-01', 'Europe/Madrid').tz('Europe/Madrid').format(),
    '2021-01-01T00:00:00+01:00'
  );
  assert.equal(
    dayjs.tz('2021-06-01', 'Europe/Madrid').format(),
    '2021-06-01T00:00:00+02:00'
  );
  assert.equal(
    dayjs.tz('2021-06-01', 'Europe/Madrid').tz('Europe/Madrid').format(),
    '2021-06-01T00:00:00+02:00'
  );
});
