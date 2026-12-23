const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);
dayjs.extend(utc);

test('dayjs.utc accepts multiple formats in strict mode like dayjs does', () => {
  const formats = ['YYYY-MM-DDTHH:mm:ss.SSS[Z]', 'YYYY-MM-DDTHH:mm:ss[Z]'];

  ['2020-10-15T12:34:56.789Z', '2020-10-15T12:34:56Z'].forEach((it) => {
    const local = dayjs(it, formats, true);
    const date = dayjs.utc(it, formats, true);

    assert.equal(date.isValid(), local.isValid());
    assert.equal(date.isUTC(), true);
    assert.equal(date.valueOf(), local.valueOf());
  });
});
