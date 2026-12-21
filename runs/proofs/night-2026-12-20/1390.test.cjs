const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test("format('Y') returns the year '2021' instead of a timezone offset", () => {
  const d = dayjs('2021-03-15T12:00:00Z');
  assert.equal(d.format('Y'), '2021');
});
