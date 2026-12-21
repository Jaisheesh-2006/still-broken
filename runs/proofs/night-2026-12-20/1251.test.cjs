const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("12/30") defaults to the current year instead of 2001', () => {
  const d = dayjs('12/30');
  assert.equal(d.date(), 30);
  assert.notEqual(d.year(), 2001);
  assert.ok(!d.format().startsWith('2001-12-30'));
});
