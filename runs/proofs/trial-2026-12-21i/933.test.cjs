const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('parses digit-only strings without separators using the given format', () => {
  [
    ['02022000', 'DDMMYYYY', '02/02/2000'],
    ['31122000', 'DDMMYYYY', '31/12/2000'],
    ['12312000', 'MMDDYYYY', '31/12/2000'],
    ['20001231', 'YYYYMMDD', '31/12/2000'],
    ['311200', 'DDMMYY', '31/12/2000']
  ].forEach(([input, format, expected]) => {
    assert.equal(dayjs(input, format).format('DD/MM/YYYY'), expected);
  });
});
