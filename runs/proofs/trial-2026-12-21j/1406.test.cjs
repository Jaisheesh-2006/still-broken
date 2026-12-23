const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('cloning a utcOffset(1, true) instance keeps the same formatted time', () => {
  const instance = dayjs.utc('2000-01-01T06:01:02Z').utcOffset(1, true);
  const cloned = instance.clone();

  assert.equal(cloned.format(), '2000-01-01T06:01:02+01:00');
  assert.equal(cloned.format(), instance.format());
});
