const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('hour() on a dayjs.tz date keeps the zone offset and the day', () => {
  const result = dayjs
    .tz('2021-07-01T00:00:00+02:00', 'Europe/Paris')
    .hour(12)
    .format();
  assert.equal(result, '2021-07-01T12:00:00+02:00');
});
