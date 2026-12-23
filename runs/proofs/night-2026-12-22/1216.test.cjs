const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('issue 1216: America/Los_Angeles is -07:00 on 2020-08-01 for every input', () => {
  const zone = 'America/Los_Angeles';

  assert.equal(dayjs.tz(1596265200000, zone).format(), '2020-08-01T00:00:00-07:00');
  assert.equal(dayjs.tz('2020-08-01', zone).format(), '2020-08-01T00:00:00-07:00');
  assert.equal(dayjs('2020-08-01').tz(zone).format('Z'), '-07:00');
  assert.equal(dayjs('2020-08-01').tz(zone).utcOffset() / 60, -7);
});
