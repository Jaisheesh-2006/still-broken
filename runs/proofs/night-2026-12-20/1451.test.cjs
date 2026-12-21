const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf("y") with timezone and utc (issue 1451)', () => {
  const tz = 'America/Puerto_Rico';
  const now = new Date('2021-03-30T12:00:00Z');

  assert.equal(dayjs(now, tz).startOf('y').format(), '2021-01-01T00:00:00-04:00');
  assert.equal(dayjs(now, tz).startOf('y').utc().format(), '2021-01-01T04:00:00Z');
  assert.equal(dayjs(now).tz(tz).startOf('y').format(), '2021-01-01T00:00:00-04:00');
  assert.equal(dayjs(now).tz(tz).startOf('y').utc().format(), '2021-01-01T04:00:00Z');
});
