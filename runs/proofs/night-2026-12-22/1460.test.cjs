const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const localeData = require('dayjs/plugin/localeData');

dayjs.extend(localeData);

test('dayjs.localeData().longDateFormat works for the default en locale', () => {
  const result = [];
  assert.doesNotThrow(() => {
    result.push(dayjs.localeData().longDateFormat('L'));
  });
  assert.equal(typeof result[0], 'string');
});
