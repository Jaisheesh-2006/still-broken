const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('manipulating a timezoned date gives a valid date', () => {
  const base = dayjs('2021-03-15T12:00:00Z').tz('America/New_York');
  const date = base.startOf('month');

  assert.equal(date.isValid(), true);
  assert.notEqual(date.format(), 'Invalid Date');
  assert.equal(base.endOf('month').isValid(), true);
  assert.equal(base.add(1, 'day').isValid(), true);
});
