const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/toObject'));

test("slashed date .utc().toObject() has no NaN and matches the dashed date", () => {
  const expected = dayjs('2020-11-20T19:01:03.775Z').utc().toObject();
  const actual = dayjs('2020/11/20T19:01:03.775Z').utc().toObject();
  Object.values(actual).forEach((value) => {
    assert.equal(Number.isNaN(value), false);
  });
  assert.deepEqual(actual, expected);
});
