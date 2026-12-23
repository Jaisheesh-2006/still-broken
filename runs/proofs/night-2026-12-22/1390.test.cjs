const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('format("Y") returns the year instead of the timezone offset', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-03-15T12:00:00Z') });
  assert.equal(dayjs().format('Y'), '2021');
});
