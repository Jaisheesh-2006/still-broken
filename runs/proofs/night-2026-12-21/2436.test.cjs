const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('format("x") returns the Unix timestamp in milliseconds, not "x"', () => {
  const first = '2023-09-01T08:12:16.468+00:00';
  const second = '2020-03-25T02:53:51.259Z';
  assert.equal(dayjs(first).format('x'), String(new Date(first).getTime()));
  assert.equal(dayjs(second).format('x'), String(new Date(second).getTime()));
});
