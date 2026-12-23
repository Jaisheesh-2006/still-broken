const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('ISO8601 date with explicit -0400 timezone formats correctly (issue 917)', () => {
  const formatted = dayjs('2020-05-25T11:53:47-0400').format('dddd, MMMM D, YYYY - HH:mm');
  assert.equal(formatted, 'Monday, May 25, 2020 - 11:53');
});
