const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('new dayjs.Dayjs() does not throw "dayjs.Dayjs is not a constructor" (issue #1541)', () => {
  assert.doesNotThrow(() => new dayjs.Dayjs({}));
});
