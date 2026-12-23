const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const isSameOrAfter = require('dayjs/plugin/isSameOrAfter');

test('dayjs.extend(window.isSameOrAfter) gives no error (issue 1494)', () => {
  // The UMD build has no property named isSameOrAfter, so window.isSameOrAfter is undefined
  const windowIsSameOrAfter = isSameOrAfter.isSameOrAfter;
  let outcome = 'no error';
  try {
    dayjs.extend(windowIsSameOrAfter);
  } catch (e) {
    outcome = e.message;
  }
  // The issue reports "Cannot read property '$i' of undefined" and expects "no error"
  assert.equal(outcome, 'no error');
});
