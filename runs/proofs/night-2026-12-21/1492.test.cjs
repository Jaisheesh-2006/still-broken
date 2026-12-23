const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict parse with YYYY-MM-DDTHH:mm:ss.SSSZZ is valid for any ISO offset', () => {
  const format = 'YYYY-MM-DDTHH:mm:ss.SSSZZ';
  [
    '2021-04-28T00:00:00.000+0000',
    '2021-04-28T05:30:00.000+0530',
    '2021-04-27T19:00:00.000-0500'
  ].forEach((input) => {
    assert.equal(dayjs(input, format, true).isValid(), true, input);
  });
});
