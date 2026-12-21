const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

test('dayjs.duration creates a duration object from a diff', () => {
  const date1 = dayjs('2019-01-25');
  const date2 = dayjs('2018-06-05');
  assert.equal(typeof dayjs.duration, 'function');
  const duration = dayjs.duration(date1.diff(date2));
  assert.equal(typeof duration, 'object');
  assert.equal(duration.asMilliseconds(), 234 * 24 * 60 * 60 * 1000);
  assert.equal(duration.asDays(), 234);
});
