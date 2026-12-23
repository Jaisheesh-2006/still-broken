const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const localeData = require('dayjs/plugin/localeData');
const localizedFormat = require('dayjs/plugin/localizedFormat');

dayjs.extend(localeData);
dayjs.extend(localizedFormat);

test('dayjs.localeData().longDateFormat works for the en locale', () => {
  const date = dayjs('2020-03-04T05:06:07');
  ['L', 'LL', 'LLL', 'LLLL', 'LT', 'LTS'].forEach((key) => {
    let longFormat;
    assert.doesNotThrow(() => {
      longFormat = dayjs.localeData().longDateFormat(key);
    });
    assert.equal(typeof longFormat, 'string');
    assert.equal(date.format(longFormat), date.format(key));
  });
});
