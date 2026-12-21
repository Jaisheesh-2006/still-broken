const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/localeData'));

test('en locale has formats so localeData().longDateFormat works', () => {
  assert.equal(typeof dayjs.Ls.en.formats, 'object');
  assert.notEqual(dayjs.Ls.en.formats, null);
  let result;
  assert.doesNotThrow(() => {
    result = dayjs.localeData().longDateFormat('L');
  });
  assert.equal(typeof result, 'string');
  assert.notEqual(result, '');
});
