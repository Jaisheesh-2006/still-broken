const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('strict customParseFormat does not return Invalid Date for ZZ offsets', () => {
  const format = 'YYYY-MM-DD HH:mm:ss ZZ';
  const inputs = [
    '2018-03-01 00:01:00 +0000',
    '2018-04-01 00:01:00 +0000',
    '2018-03-01 00:01:00 +0600',
    '2018-04-01 00:01:00 -0200'
  ];
  inputs.forEach((input) => {
    const parsed = dayjs(input, format, true);
    assert.notEqual(String(parsed.$d), 'Invalid Date', `${input} parsed as Invalid Date`);
  });

  const bad = dayjs('2018-04-01 00:01:00 -0200', format, true);
  assert.equal(bad.$y, 2018);
  assert.equal(bad.$M, 3);
  assert.equal(bad.$D, 1);
});
