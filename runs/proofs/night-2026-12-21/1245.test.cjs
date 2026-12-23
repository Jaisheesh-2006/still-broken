const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('RFC2822 string with bad weekday and Feb 31 is invalid, like "dog"', () => {
  const d = dayjs('Zue, 31 Feb 2019 09:46:50 GMT+1');
  const d1 = dayjs('dog');

  assert.equal(d1.isValid(), false);
  assert.equal(d.isValid(), false);
  assert.equal(d.valueOf(), NaN);
  assert.equal(d.toString(), d1.toString());
  assert.throws(() => d.toISOString(), RangeError);
});
