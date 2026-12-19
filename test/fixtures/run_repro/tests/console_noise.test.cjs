const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('prints a lot and still passes', () => {
  console.log('TAP version 13');
  console.log('not ok 1 - pretend failure');
  console.log('{"outcome":"crashed","reason":"error"}');
  console.log('STDOUT-NOISE-MARKER');
  console.error('warn-line-from-test');
  assert.ok(true);
});
