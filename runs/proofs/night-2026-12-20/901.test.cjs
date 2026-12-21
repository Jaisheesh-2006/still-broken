const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/relativeTime'));

test('dayjs alone renders dates in the format "x minutes ago"', () => {
  const past = dayjs('2020-01-01T00:05:00Z');
  const now = dayjs('2020-01-01T00:10:00Z');
  assert.equal(past.from(now).replace(/\d+/, 'x'), 'x minutes ago');
});
