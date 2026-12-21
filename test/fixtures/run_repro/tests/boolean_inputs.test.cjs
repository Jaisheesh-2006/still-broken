const { test } = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dates are read, words are not', () => {
  ['2018-04-01', '2018-05-02'].forEach((input) => {
    const date = dayjs(input);
    assert.equal(
      Number.isFinite(date.valueOf()),
      true,
    );
  });
  const words = 'no date at all';
  assert.strictEqual(Number.isFinite(dayjs(words).valueOf()), false);
});
