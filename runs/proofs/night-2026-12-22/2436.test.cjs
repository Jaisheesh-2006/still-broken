const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('format("x") returns the Unix timestamp in milliseconds, not "x"', () => {
  const inputs = ['2023-09-01T08:12:16.468+00:00', '2020-03-25T02:53:51.259Z'];
  inputs.forEach((input) => {
    const output = dayjs(input).format('x');
    assert.notEqual(output, 'x');
    assert.equal(output, String(new Date(input).getTime()));
  });
});
