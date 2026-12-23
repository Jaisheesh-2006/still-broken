const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs.duration creates a duration object from a diff with no plugin set up', () => {
  const date1 = dayjs('2019-01-25');
  const date2 = dayjs('2018-06-05');
  assert.equal(typeof dayjs.duration, 'function');
  const created = dayjs.duration(date1.diff(date2));
  assert.equal(typeof created, 'object');
});
