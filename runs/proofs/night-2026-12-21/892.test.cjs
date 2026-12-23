const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(value, null) does not break', () => {
  assert.doesNotThrow(() => dayjs('value', null));
});
