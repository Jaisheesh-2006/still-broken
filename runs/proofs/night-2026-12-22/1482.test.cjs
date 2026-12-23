const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const en = require('dayjs/locale/en');

test('en locale has an ordinal function and Do formats without error (issue 1482)', () => {
  dayjs.extend(advancedFormat);
  dayjs.locale(en);
  assert.equal(typeof en.ordinal, 'function');
  assert.doesNotThrow(() => dayjs().format('dddd, MMM Do, YYYY'));
});
