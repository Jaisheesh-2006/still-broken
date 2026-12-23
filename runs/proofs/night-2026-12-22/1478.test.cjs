const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test('dayjs.utc gives the same instant for a +9:30 offset with or without a colon', () => {
  const withColon = dayjs.utc('2021-05-18T10:30:00+09:30');
  const noColon = dayjs.utc('2021-05-18T10:30:00+0930');
  assert.equal(withColon.isUTC(), true);
  assert.equal(noColon.isUTC(), true);
  assert.equal(noColon.valueOf(), withColon.valueOf());
  assert.equal(noColon.format(), withColon.format());
});
