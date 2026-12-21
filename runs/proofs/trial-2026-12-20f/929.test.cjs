const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test('strict parsing with ZZ returns the date written in the string', () => {
  const format = 'YYYY-MM-DD HH:mm:ss ZZ';
  const cases = [
    ['2018-03-01 00:01:00 +0000', 0],
    ['2018-04-01 00:01:00 +0000', 0],
    ['2018-03-01 00:01:00 +0600', 360],
    ['2018-04-01 00:01:00 -0200', -120]
  ];
  cases.forEach(([input, offset]) => {
    const parsed = dayjs(input, format, true);
    assert.equal(parsed.utcOffset(offset).format(format), input);
  });
});
