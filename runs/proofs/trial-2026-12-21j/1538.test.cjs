const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('dayjs.duration(date1.diff(date2)) creates a duration for the same span', () => {
  const date1 = dayjs('2019-01-25');
  const date2 = dayjs('2018-06-05');
  const diff = date1.diff(date2);
  assert.equal(typeof dayjs.duration, 'function');
  const created = dayjs.duration(diff);
  assert.equal(dayjs.isDuration(created), true);
  assert.equal(created.asMilliseconds(), diff);
  assert.equal(created.milliseconds(), 0);
  assert.equal(created.valueOf(), diff);
  assert.equal(created.add(1, 'day').asMilliseconds(), (diff + (24 * 60 * 60 * 1000)));
});
