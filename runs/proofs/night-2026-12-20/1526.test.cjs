const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('today.isSame(undefined, "day") does not return true', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2021-06-15T10:00:00.000Z') });
  try {
    const today = dayjs('2021-06-15T10:00:00.000Z');
    assert.notEqual(today.isSame(undefined, 'day'), true);
  } finally {
    t.mock.timers.reset();
  }
});
