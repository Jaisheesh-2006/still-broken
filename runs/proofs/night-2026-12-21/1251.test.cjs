const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("12/30") uses the current year (2020) as the default year', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  const d = dayjs('12/30');
  assert.equal(d.format('YYYY-MM-DD'), '2020-12-30');
});
