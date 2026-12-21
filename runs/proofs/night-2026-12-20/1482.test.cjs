const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');

test('format with Do works after advancedFormat and the en locale are loaded (issue 1482)', () => {
  dayjs.extend(advancedFormat);
  dayjs.locale('en');
  assert.doesNotThrow(() => dayjs('2020-11-05').format('dddd, MMM Do, YYYY'));
});
