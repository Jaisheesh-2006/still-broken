const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

// Taken while the file loads: TZ must already be set by then.
const offsetAtLoad = new Date(2024, 0, 1).getTimezoneOffset();

test('local offset in January is 300 minutes behind UTC', () => {
  assert.strictEqual(offsetAtLoad, 300);
});
