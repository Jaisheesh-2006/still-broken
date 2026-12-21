const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('semantically invalid RFC2822 string is rejected like "dog"', () => {
  const time = 'Zue, 31 Feb 2019 09:46:50 GMT+1';
  const d = dayjs(time);
  const d1 = dayjs('dog');

  assert.throws(() => d1.toISOString(), RangeError);
  assert.equal(d.isValid(), false);
  assert.throws(() => d.toISOString(), RangeError);
});
