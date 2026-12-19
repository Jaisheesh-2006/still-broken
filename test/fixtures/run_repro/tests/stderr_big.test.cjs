const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('writes a lot to stderr', () => {
  process.stderr.write('x'.repeat(5000) + 'END_MARKER');
  assert.ok(true);
});
