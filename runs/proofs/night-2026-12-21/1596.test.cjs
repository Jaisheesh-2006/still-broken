const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(utc);
dayjs.extend(customParseFormat);

test('dayjs.utc with an array of formats in strict mode parses like dayjs', () => {
  const formats = ['YYYY-MM-DDTHH:mm:ss.SSS[Z]', 'YYYY-MM-DDTHH:mm:ss[Z]'];

  ['2020-10-15T12:34:56.789Z', '2020-10-15T12:34:56Z'].forEach((it) => {
    const expected = dayjs(it, formats, true);
    const actual = dayjs.utc(it, formats, true);
    assert.equal(actual.isValid(), expected.isValid());
    assert.equal(actual.valueOf(), expected.valueOf());
  });
});
