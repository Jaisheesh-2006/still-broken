const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/weekOfYear'));
dayjs.extend(require('dayjs/plugin/weekYear'));

test('weekYear() does not just return the calendar year 2021 for 2021-01-01', () => {
  const result = dayjs('2021-01-01').weekYear();
  assert.notStrictEqual(result, 2021);
});
