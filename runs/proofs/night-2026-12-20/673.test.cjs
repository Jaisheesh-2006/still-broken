const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('toDate() returns the local time of the dayjs object', () => {
  const d = dayjs(new Date(76));
  const date = d.toDate();
  assert.ok(date instanceof Date);
  assert.equal(date.getFullYear(), d.year());
  assert.equal(date.getMonth(), d.month());
  assert.equal(date.getDate(), d.date());
  assert.equal(date.getHours(), d.hour());
  assert.equal(date.getMinutes(), d.minute());
  assert.equal(date.getSeconds(), d.second());
  assert.equal(date.getMilliseconds(), d.millisecond());
  assert.equal(date.getTime(), d.valueOf());
});
