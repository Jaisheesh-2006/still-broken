const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict customParseFormat accepts strings whose offset differs from local zone', () => {
  const format = 'YYYY-MM-DD HH:mm:ss ZZ';
  const cases = [
    ['2018-03-01 00:01:00 +0000', '2018-03-01T00:01:00.000Z'],
    ['2018-04-01 00:01:00 +0000', '2018-04-01T00:01:00.000Z'],
    ['2018-03-01 00:01:00 +0600', '2018-02-28T18:01:00.000Z'],
    ['2018-04-01 00:01:00 -0200', '2018-04-01T02:01:00.000Z']
  ];
  cases.forEach(([input, iso]) => {
    const parsed = dayjs(input, format, true);
    assert.equal(parsed.isValid(), true, `${input} should be valid in strict mode`);
    assert.equal(parsed.toISOString(), iso);
  });
});
