const { test } = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('parses an ISO string', () => {
  assert.equal(dayjs('2018-04-01T00:01:00.000Z').toISOString(), '2018-04-01T00:01:00.000Z');
});

test('reads the epoch', () => {
  assert.strictEqual(dayjs(0).valueOf(), 0);
});
