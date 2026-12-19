const { test } = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('parses', () => {
  // The fake parses a date-only string as midnight, so this expectation is wrong on purpose.
  assert.equal(dayjs('2018-04-01').toISOString(), '2018-04-01T00:01:00.000Z');
});
