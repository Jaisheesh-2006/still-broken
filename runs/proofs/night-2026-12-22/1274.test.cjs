const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('duration compares by milliseconds through valueOf', () => {
  const d1 = dayjs.duration(1, 'second');
  const d2 = dayjs.duration(2, 'second');
  assert.equal(d2 > d1, true);
  assert.equal(d1 < d2, true);
  assert.equal(d1.valueOf(), 1000);
  assert.equal(d2.valueOf(), 2000);
});
