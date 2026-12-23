const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const localizedFormat = require('dayjs/plugin/localizedFormat');

dayjs.extend(customParseFormat);
dayjs.extend(advancedFormat);
dayjs.extend(localizedFormat);

test('parsing with an array of formats honours the post meridiem', () => {
  const formats = ['LT', 'h:mm', 'hh', 'h a', 'h'];
  const cases = [
    ['3p', '3:00 PM'],
    ['3:03 PM', '3:03 PM']
  ];
  cases.forEach((c) => {
    assert.equal(dayjs(c[0], formats).format('LT'), c[1]);
  });
});
