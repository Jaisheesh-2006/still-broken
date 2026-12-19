const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('the parent environment does not leak into the child', () => {
  assert.strictEqual(process.env.NS_RUN_REPRO_CANARY, undefined);
});
