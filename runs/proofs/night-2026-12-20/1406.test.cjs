const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('clone of utc(...).utcOffset(1, true) is identical to the original', () => {
  const original = dayjs.utc('2000-01-01T06:01:02Z').utcOffset(1, true);
  const cloned = original.clone();

  assert.equal(original.format(), '2000-01-01T06:01:02+01:00');
  assert.equal(cloned.format(), '2000-01-01T06:01:02+01:00');

  assert.equal(cloned.valueOf(), original.valueOf());
  assert.equal(cloned.toISOString(), original.toISOString());
  assert.equal(cloned.utcOffset(), original.utcOffset());
  assert.equal(cloned.isUTC(), original.isUTC());
  assert.equal(cloned.hour(), original.hour());
  assert.equal(cloned.minute(), original.minute());
  assert.equal(cloned.second(), original.second());
  assert.equal(cloned.format('YYYY-MM-DD HH:mm:ss Z'), original.format('YYYY-MM-DD HH:mm:ss Z'));
});
