const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs parses 20170719T112552+0000 into the fields shown in the issue', () => {
  const d = dayjs('20170719T112552+0000');
  assert.equal(d.$y, 2017);
  assert.equal(d.$M, 6);
  assert.equal(d.$D, 19);
  assert.equal(d.$W, 3);
  assert.equal(d.$H, 11);
  assert.equal(d.$m, 25);
  assert.equal(d.$s, 52);
  assert.equal(d.$ms, 0);
});
