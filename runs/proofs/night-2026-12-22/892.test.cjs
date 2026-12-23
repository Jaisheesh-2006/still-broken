const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(value, null) works like dayjs(value, undefined)', () => {
  const value = 'value';
  const expected = dayjs(value, undefined);
  let actual;
  assert.doesNotThrow(() => {
    actual = dayjs(value, null);
  });
  assert.equal(actual.isValid(), expected.isValid());
  assert.equal(actual.toString(), expected.toString());
});
