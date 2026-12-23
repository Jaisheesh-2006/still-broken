const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const en = require('dayjs/locale/en');

test('format with Do raises no "ordinal is not a function" error (issue 1482)', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-11-05T12:00:00Z') });
  dayjs.extend(advancedFormat);
  dayjs.locale(en);
  let message = '';
  let result;
  try {
    result = dayjs().format('dddd, MMM Do, YYYY');
  } catch (e) {
    message = e.message;
  }
  assert.doesNotMatch(message, /ordinal is not a function/);
  assert.equal(message, '');
  assert.equal(typeof result, 'string');
});
