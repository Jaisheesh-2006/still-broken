const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('TZ is set in the child', () => {
  assert.strictEqual(process.env.TZ, 'Asia/Tokyo');
});
