const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('diff in day counts the calendar day change from 23:00 to 00:00', () => {
  const start = dayjs('2019-09-28T23:00:00');
  const end = dayjs('2019-09-29T00:00:00');
  assert.equal(end.diff(start, 'hour'), 1);
  assert.equal(end.diff(start, 'minute') % 60, 0);
  assert.equal(end.diff(start, 'day'), 1);
});
