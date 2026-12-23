const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs().toDate() is the same local-time Date as new Date()', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  const date = dayjs().toDate();
  const local = new Date();
  assert.ok(date instanceof Date);
  assert.equal(date.getTime(), local.getTime());
  assert.equal(date.toString(), local.toString());
  assert.equal(date.getHours(), local.getHours());
});
