const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('parses separator-less strings with an explicit format', () => {
  assert.equal(dayjs('02022000', 'DDMMYYYY').format('DD/MM/YYYY'), '02/02/2000');
  assert.equal(dayjs('02022000', 'DDMMYYYY', true).format('DD/MM/YYYY'), '02/02/2000');
  assert.equal(dayjs('31122000', 'DDMMYYYY').format('DD/MM/YYYY'), '31/12/2000');
  assert.equal(dayjs('20000202', 'YYYYMMDD').format('DD/MM/YYYY'), '02/02/2000');
  assert.equal(dayjs('02022000', 'MMDDYYYY').format('DD/MM/YYYY'), '02/02/2000');
});
