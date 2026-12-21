const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/isSameOrBefore'));
dayjs.extend(require('dayjs/plugin/isSameOrAfter'));

test('dayjs("2019-01-25").format() does not throw a TypeError', () => {
  assert.doesNotThrow(() => {
    dayjs('2019-01-25').format();
  }, TypeError);
});
