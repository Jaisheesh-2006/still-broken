const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('dayjs.duration builds a duration object from a diff', () => {
  const date1 = dayjs('2019-01-25');
  const date2 = dayjs('2018-06-05');
  assert.equal(typeof dayjs.duration, 'function');
  const created = dayjs.duration(date1.diff(date2));
  assert.equal(typeof created, 'object');
  assert.equal(dayjs.isDuration(created), true);
  assert.equal(created.years(), 0);
  assert.equal(created.months(), 7);
  assert.equal(created.days(), 24);
});
