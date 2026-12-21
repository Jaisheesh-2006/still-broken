const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz(...).startOf("month") ignores a DST change inside the month, like dayjs.utc', () => {
  const today = '2021-03-01';
  const isoDate01 = dayjs.utc(today).startOf('month').toISOString();
  const isoDate02 = dayjs.tz(today, 'UTC').startOf('month').toISOString();
  assert.equal(isoDate01, '2021-03-01T00:00:00.000Z');
  assert.equal(isoDate02, '2021-03-01T00:00:00.000Z');

  // Europe/Paris is UTC+1 on 2021-03-01 and UTC+2 on 2021-03-31 (DST began 2021-03-28).
  // Midnight 2021-03-01 in Paris is 2021-02-28T23:00:00.000Z.
  const paris = dayjs.tz('2021-03-31 12:00:00', 'Europe/Paris').startOf('month');
  assert.equal(paris.toISOString(), '2021-02-28T23:00:00.000Z');
});
