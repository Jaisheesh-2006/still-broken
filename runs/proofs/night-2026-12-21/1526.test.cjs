const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('today.isSame(undefined, "day") is not true', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  const today = dayjs();
  assert.notEqual(today.isSame(undefined, 'day'), true);
});
