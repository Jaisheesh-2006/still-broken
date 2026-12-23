const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz dates compare correctly with isAfter in Europe/Berlin', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });

  const before = dayjs.tz('2021-01-03 21:00:00', 'Europe/Berlin');
  const after = dayjs.tz('2021-01-03 21:30:00', 'Europe/Berlin');
  const plainBefore = dayjs('2021-01-03T20:00:00+01:00');
  const plainAfter = dayjs('2021-01-03T20:30:00+01:00');

  assert.equal(after.isAfter(before), true);
  assert.equal(before.isAfter(after), false);
  assert.equal(after.isAfter(plainBefore), true);
  assert.equal(plainAfter.isAfter(before), true);
  assert.equal(before.isSame(plainBefore), true);
  assert.equal(after.isSame(plainAfter), true);
});
