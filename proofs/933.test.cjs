const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('dayjs parses digit strings without separators using the given format', () => {
  assert.equal(dayjs('02022000', 'DDMMYYYY').format('DD/MM/YYYY'), '02/02/2000');
  assert.equal(dayjs('20000202', 'YYYYMMDD').format('DD/MM/YYYY'), '02/02/2000');
  assert.equal(dayjs('02022000', 'MMDDYYYY').format('DD/MM/YYYY'), '02/02/2000');
  assert.equal(dayjs('150320', 'DDMMYY').format('DD/MM/YYYY'), '15/03/2020');
});
