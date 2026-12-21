const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('dayjs(string, formats) does not mutate the passed array of formats', () => {
  const FORMATS = ['DD-MM-YYYY', 'DD.MM.YYYY'];
  assert.deepEqual(FORMATS, ['DD-MM-YYYY', 'DD.MM.YYYY']);
  assert.deepEqual(Object.keys(FORMATS), ['0', '1']);
  dayjs('22.11.2022', FORMATS);
  assert.deepEqual(FORMATS, ['DD-MM-YYYY', 'DD.MM.YYYY']);
  assert.deepEqual(Object.keys(FORMATS), ['0', '1']);
});
