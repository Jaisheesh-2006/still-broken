const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('issue 1561: strict customParseFormat with meridiem and format arrays', () => {
  const time = dayjs(
    '04:59:00.900 PM',
    ['HH:mm:ss.SSSSSSS', 'HH:mm:ss', 'HH:mm', 'h:mm A', 'h:mm:ss A', 'h:mm:ss.SSS A'],
    true
  );
  assert.equal(time.isValid(), true);
  // dayjs formats milliseconds only (SSS), so pad to the nanosecond form the issue expects
  assert.equal(time.format('HH:mm:ss.SSS') + '000000', '16:59:00.900000000');

  const parsed = dayjs(
    '2021-06-30T16:55+00:00',
    [
      'MM-DD-YYYY h:mm A',
      'MM-DD-YYYY h:mm:ss A',
      'MM-DD-YYYY h:mm:ss.SSSSSSSSS A',
      'YYYY-MM-DD[T]HH:mm:ss.SSSSSSSSSZ',
      'YYYY-MM-DD[T]HH:mm:ssZ',
      'YYYY-MM-DD[T]HH:mmZ'
    ],
    true
  );
  assert.equal(parsed.isValid(), true);
});
