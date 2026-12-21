const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf/endOf keep the Europe/Berlin timezone with the timezone plugin', () => {
  const start = dayjs.tz('2020-11-02T00:00:00', 'Europe/Berlin').startOf('month');
  assert.equal(start.toDate().toISOString(), '2020-10-31T23:00:00.000Z');
  assert.equal(start.valueOf(), Date.parse('2020-10-31T23:00:00.000Z'));
  assert.equal(start.format('YYYY-MM-DD HH:mm:ss Z'), '2020-11-01 00:00:00 +01:00');

  const end = dayjs.tz('2020-11-02T00:00:00', 'Europe/Berlin').endOf('month');
  assert.equal(end.toDate().toISOString(), '2020-11-30T22:59:59.999Z');
});
