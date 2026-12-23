const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('utcOffset with a "+00:15" or "-00:15" string applies minutes, not hours', () => {
  const plus = dayjs.utc('2026-01-01T12:00:00Z').utcOffset('+00:15');
  assert.equal(plus.utcOffset(), 15);
  assert.equal(plus.format(), '2026-01-01T12:15:00+00:15');

  const minus = dayjs.utc('2026-01-01T12:00:00Z').utcOffset('-00:15');
  assert.equal(minus.utcOffset(), -15);
  assert.equal(minus.format(), '2026-01-01T11:45:00-00:15');
});
