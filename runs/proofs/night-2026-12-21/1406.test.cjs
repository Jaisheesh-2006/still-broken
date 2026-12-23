const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('clone of dayjs.utc(...).utcOffset(1, true) formats like the original', () => {
  const original = dayjs.utc('2000-01-01T06:01:02Z').utcOffset(1, true);
  const originalText = original.format();
  const cloned = original.clone();
  const clonedText = cloned.format();

  assert.equal(originalText, '2000-01-01T06:01:02+01:00');
  assert.equal(clonedText, '2000-01-01T06:01:02+01:00');
  assert.equal(clonedText, originalText);
});
