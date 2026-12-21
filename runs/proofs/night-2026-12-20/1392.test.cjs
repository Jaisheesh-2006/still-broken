const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/weekOfYear'));
dayjs.extend(require('dayjs/plugin/weekYear'));

test('weekYear() returns the week of the year, not the year (issue 1392)', () => {
  const d = dayjs('2021-01-01');
  const result = d.weekYear();
  assert.notStrictEqual(result, 2021);
  assert.strictEqual(result, d.week());
});
