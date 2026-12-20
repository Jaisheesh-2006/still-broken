const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('strict customParseFormat returns a valid date when the ZZ offset differs from the local zone', () => {
  const format = 'YYYY-MM-DD HH:mm:ss ZZ';
  const bad = dayjs('2018-04-01 00:01:00 +0000', format, true);
  assert.equal(bad.isValid(), true);
  assert.equal(bad.year(), 2018);
  assert.equal(bad.month(), 3);
  assert.equal(bad.date(), 1);

  const inputs = ['2018-03-01 00:01:00 +0600', '2018-04-01 00:01:00 -0200'];
  inputs.forEach((input) => {
    const parsed = dayjs(input, format, true);
    assert.equal(parsed.isValid(), true, input);
    assert.equal(parsed.year(), 2018, input);
  });
});
