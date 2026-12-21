const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test('utcOffset("+00:15") and "-00:15" apply a 15-minute offset, not 15 hours', () => {
  const date = dayjs.utc('2026-01-01T12:00:00Z').utcOffset('+00:15');
  assert.equal(date.utcOffset(), 15);
  assert.equal(date.format(), '2026-01-01T12:15:00+00:15');

  const neg = dayjs.utc('2026-01-01T12:00:00Z').utcOffset('-00:15');
  assert.equal(neg.utcOffset(), -15);
  assert.equal(neg.format(), '2026-01-01T11:45:00-00:15');
});
