const { test } = require('node:test');
const assert = require('node:assert/strict');

require('dayjs');

test('long assertion message', () => {
  assert.equal('a'.repeat(2000), 'b'.repeat(2000));
});
