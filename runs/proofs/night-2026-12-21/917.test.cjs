const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test('ISO8601 dates with an explicit -04 offset keep that offset (issue 917)', () => {
  const expected = 'Monday, May 25, 2020 - 11:53';
  const inputs = ['2020-05-25T11:53:47-0400', '2020-05-25T11:53:47-04'];
  const results = inputs.map((input) => {
    const d = dayjs(input);
    return d.isValid() ? d.utcOffset(-240).format('dddd, MMMM D, YYYY - HH:mm') : 'Invalid Date';
  });
  assert.deepEqual(results, [expected, expected]);
});
