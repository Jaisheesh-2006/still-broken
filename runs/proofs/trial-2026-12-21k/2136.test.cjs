const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('dayjs(string, formats) does not mutate the passed array of formats', () => {
  const FORMATS = ['DD-MM-YYYY', 'DD.MM.YYYY'];
  assert.deepEqual(Object.keys(FORMATS), ['0', '1']);
  dayjs('22.11.2022', FORMATS);
  assert.deepEqual(FORMATS, ['DD-MM-YYYY', 'DD.MM.YYYY']);
  assert.deepEqual(Object.keys(FORMATS), ['0', '1']);
});
