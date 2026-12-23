const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('new dayjs.Dayjs() does not fail with "dayjs.Dayjs is not a constructor"', () => {
  let outcome = '';
  try {
    const demo = new dayjs.Dayjs();
    outcome = String(demo.isValid());
  } catch ({ message }) {
    outcome = message;
  }
  assert.notEqual(outcome, 'dayjs.Dayjs is not a constructor');
});
