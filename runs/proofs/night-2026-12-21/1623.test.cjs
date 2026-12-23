const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

test('adding a duration object to a dayjs object adds calendar units', () => {
  const day = dayjs('2021-09-02T10:00:00');
  const modifiedDay = day.add(dayjs.duration({ days: 1 }));
  assert.equal(modifiedDay.isValid(), true);
  assert.equal(modifiedDay.format('YYYY-MM-DD HH:mm:ss'), '2021-09-03 10:00:00');

  const acrossDst = dayjs('2021-03-27T12:00:00').add(dayjs.duration({ days: 1 }));
  assert.equal(acrossDst.format('YYYY-MM-DD HH:mm:ss'), '2021-03-28 12:00:00');

  const monthLater = dayjs('2021-01-01T10:00:00').add(dayjs.duration({ months: 1 }));
  assert.equal(monthLater.format('YYYY-MM-DD HH:mm:ss'), '2021-02-01 10:00:00');
});
