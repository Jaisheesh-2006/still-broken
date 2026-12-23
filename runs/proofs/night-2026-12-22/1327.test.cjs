const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz with setDefault keeps the same day for endOf and startOf day', () => {
  dayjs.tz.setDefault('America/Los_Angeles');
  const input = '2020-01-08T23:05:05-08:00';

  assert.equal(dayjs.tz(input).endOf('day').format(), '2020-01-08T23:59:59-08:00');
  assert.equal(dayjs.tz(input).startOf('day').format(), '2020-01-08T00:00:00-08:00');
});
