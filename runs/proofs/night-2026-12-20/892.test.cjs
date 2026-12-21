const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(value, null) does not break and equals dayjs(value)', () => {
  const value = '2020-05-06';
  let instance;
  assert.doesNotThrow(() => {
    instance = dayjs(value, null);
  });
  assert.equal(instance.isValid(), true);
  assert.equal(instance.valueOf(), dayjs(value).valueOf());
});
