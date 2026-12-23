const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/minMax'));

test('dayjs.max accepts mixed string and Dayjs arguments', () => {
  const expected = dayjs('2021-01-01');

  const first = dayjs.max('2021-01-01', dayjs('2020-01-01'));
  assert.equal(dayjs.isDayjs(first), true);
  assert.equal(first.valueOf(), expected.valueOf());

  const second = dayjs.max('2020-01-01', dayjs('2021-01-01'));
  assert.equal(dayjs.isDayjs(second), true);
  assert.equal(second.valueOf(), expected.valueOf());

  const third = dayjs.max(dayjs('2021-01-01'), '2020-01-01');
  assert.equal(dayjs.isDayjs(third), true);
  assert.equal(third.valueOf(), expected.valueOf());
});
