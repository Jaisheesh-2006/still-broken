const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('parses separator-less strings with a forced format', () => {
  const cases = [
    ['02022000', 'DDMMYYYY', 'DD/MM/YYYY', '02/02/2000'],
    ['20000202', 'YYYYMMDD', 'DD/MM/YYYY', '02/02/2000'],
    ['020200', 'DDMMYY', 'DD/MM/YYYY', '02/02/2000'],
    ['020220001230', 'DDMMYYYYHHmm', 'DD/MM/YYYY HH:mm', '02/02/2000 12:30']
  ];
  cases.forEach(([input, parseFormat, outFormat, expected]) => {
    assert.equal(dayjs(input, parseFormat).format(outFormat), expected);
    assert.equal(dayjs(input, parseFormat, true).format(outFormat), expected);
  });
});
