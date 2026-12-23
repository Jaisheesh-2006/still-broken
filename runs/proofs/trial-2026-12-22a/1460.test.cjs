const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const localeData = require('dayjs/plugin/localeData');

dayjs.extend(localeData);

test('en locale has formats, so localeData().longDateFormat works', () => {
  assert.ok(Object.keys(dayjs.Ls.en).includes('formats'));
  assert.doesNotThrow(() => {
    dayjs.localeData().longDateFormat('LT');
  });
});
