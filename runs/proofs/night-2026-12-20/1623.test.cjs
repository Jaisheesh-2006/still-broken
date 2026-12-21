const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

test('adding a duration object to a dayjs object adds one day', () => {
  const day = dayjs(1);
  const modifiedDay = day.add(dayjs.duration({ days: 1 }));

  assert.equal(modifiedDay.isValid(), true);
  assert.equal(modifiedDay.diff(day, 'day'), 1);
  assert.equal(modifiedDay.valueOf(), day.add(1, 'day').valueOf());
});
