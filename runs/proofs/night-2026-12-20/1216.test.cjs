const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('America/Los_Angeles is -07:00 on 2020-08-01 for every input form', () => {
  assert.equal(
    dayjs.tz(1596265200000, 'America/Los_Angeles').format(),
    '2020-08-01T00:00:00-07:00'
  );
  assert.equal(
    dayjs.tz('2020-08-01', 'America/Los_Angeles').format(),
    '2020-08-01T00:00:00-07:00'
  );
  assert.equal(
    dayjs('2020-08-01').tz('America/Los_Angeles').format(),
    '2020-08-01T00:00:00-07:00'
  );
  assert.equal(
    dayjs('2020-08-01').tz('America/Los_Angeles').utcOffset() / 60,
    -7
  );
});
