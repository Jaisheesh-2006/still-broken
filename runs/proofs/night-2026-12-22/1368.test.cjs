const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const advancedFormat = require('dayjs/plugin/advancedFormat');

dayjs.extend(customParseFormat);
dayjs.extend(advancedFormat);

test('non strict parsing gives Nov 1st 2019 for all four inputs', () => {
  const cases = [
    ['201911', 'YYYY-M'],
    ['201911', 'YYYYM'],
    ['2019-11', 'YYYY-M'],
    ['2019-11', 'YYYYM']
  ];
  cases.forEach(([input, format]) => {
    assert.equal(dayjs(input, format, false).format('MMM Do YYYY'), 'Nov 1st 2019');
  });
});
