const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('issue 684: diff in day between 2019-09-28T23:00:00 and 2019-09-29T00:00:00', () => {
  const start = dayjs('2019-09-28T23:00:00');
  const end = dayjs('2019-09-29T00:00:00');
  assert.equal(end.diff(start, 'day'), 1);
  assert.equal(end.diff(start, 'hour'), 1);
  assert.equal(end.diff(start, 'minute') % 60, 0);
});
