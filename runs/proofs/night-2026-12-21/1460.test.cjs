const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const localeData = require('dayjs/plugin/localeData');

dayjs.extend(localeData);

test('dayjs.localeData().longDateFormat works for the en locale', () => {
  const read = () => {
    try {
      return dayjs.localeData().longDateFormat('L');
    } catch (e) {
      return `threw: ${e.message}`;
    }
  };
  assert.equal(read(), 'MM/DD/YYYY');
});
