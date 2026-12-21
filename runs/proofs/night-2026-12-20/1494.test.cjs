const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs.extend(window.isSameOrAfter) gives no error (issue 1494)', () => {
  // In the browser window.isSameOrAfter is undefined, so the call is dayjs.extend(undefined)
  let error;
  try {
    dayjs.extend(undefined);
  } catch (e) {
    error = e;
  }
  // Expected behavior: "no error"
  assert.equal(error, undefined);
});
