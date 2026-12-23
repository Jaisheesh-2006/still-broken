const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('adding a duration object to a dayjs object adds calendar units', () => {
  const day = dayjs('2021-10-30T10:00:00');
  const modifiedDay = day.add(dayjs.duration({ days: 1 }));

  assert.notEqual(modifiedDay.format(), 'Invalid Date');
  assert.equal(modifiedDay.format('YYYY-MM-DD HH:mm:ss'), '2021-10-31 10:00:00');

  const monthDay = dayjs('2021-09-02T10:00:00').add(dayjs.duration({ months: 1 }));
  assert.equal(monthDay.format('YYYY-MM-DD HH:mm:ss'), '2021-10-02 10:00:00');
});
