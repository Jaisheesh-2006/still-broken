const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs({}) is now like moment({}), not an invalid date', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  const now = new Date('2020-10-15T12:00:00Z').getTime();
  assert.equal(dayjs({}).isValid(), true);
  assert.equal(dayjs({}).valueOf(), now);
});
