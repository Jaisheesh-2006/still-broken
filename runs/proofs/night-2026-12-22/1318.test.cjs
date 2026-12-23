const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs parses a compact ISO string with a +0000 offset', () => {
  const d = dayjs('20170719T112552+0000');
  assert.equal(d.isValid(), true);
  assert.equal(d.year(), 2017);
  assert.equal(d.month(), 6);
  assert.equal(d.date(), 19);
});
