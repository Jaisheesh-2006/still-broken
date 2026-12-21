const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict customParseFormat accepts strings whose offset differs from local', () => {
  const format = 'YYYY-MM-DD HH:mm:ss ZZ';
  const inputs = [
    '2018-03-01 00:01:00 +0000',
    '2018-04-01 00:01:00 +0000',
    '2018-03-01 00:01:00 +0600',
    '2018-04-01 00:01:00 -0200'
  ];
  inputs.forEach((input) => {
    assert.equal(dayjs(input, format, true).isValid(), true, input);
  });
});
