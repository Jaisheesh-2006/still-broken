const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test("format('x') returns the Unix timestamp in milliseconds", () => {
  const a = dayjs('2023-09-01T08:12:16.468+00:00');
  assert.equal(a.format('x'), String(a.valueOf()));

  const b = dayjs('2020-03-25T02:53:51.259Z');
  assert.equal(b.format('x'), String(b.valueOf()));
});
