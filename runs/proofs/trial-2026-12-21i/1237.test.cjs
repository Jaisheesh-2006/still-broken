const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('dayjs parses years 0 and 1 from "0000-01-01" and "0001-01-01"', () => {
  const cases = [
    ['0000-01-01', 0],
    ['0001-01-01', 1]
  ];
  cases.forEach(([input, year]) => {
    const parsed = dayjs(input, 'YYYY-MM-DD');
    assert.equal(parsed.year(), year);
    assert.equal(parsed.month(), 0);
    assert.equal(parsed.date(), 1);
  });
});
