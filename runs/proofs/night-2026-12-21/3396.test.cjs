const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('utcOffset with a "+00:15" or "-00:15" string applies minutes, not hours', () => {
  const date = dayjs.utc('2026-01-01T12:00:00Z').utcOffset('+00:15');
  assert.equal(date.utcOffset(), 15);
  assert.equal(date.format(), '2026-01-01T12:15:00+00:15');

  const negative = dayjs.utc('2026-01-01T12:00:00Z').utcOffset('-00:15');
  assert.equal(negative.utcOffset(), -15);
  assert.equal(negative.format(), '2026-01-01T11:45:00-00:15');
});
