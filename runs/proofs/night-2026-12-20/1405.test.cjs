const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/minMax'));

test("dayjs.max with mixed string and Dayjs arguments returns dayjs('2021-01-01')", () => {
  const first = dayjs.max('2021-01-01', dayjs('2020-01-01'));
  assert.equal(dayjs.isDayjs(first), true);
  assert.equal(first.format('YYYY-MM-DD'), '2021-01-01');
  assert.equal(first.isSame(dayjs('2021-01-01')), true);

  const second = dayjs.max('2020-01-01', dayjs('2021-01-01'));
  assert.equal(dayjs.isDayjs(second), true);
  assert.equal(second.format('YYYY-MM-DD'), '2021-01-01');
  assert.equal(second.isSame(dayjs('2021-01-01')), true);

  const third = dayjs.max(dayjs('2021-01-01'), '2020-01-01');
  assert.equal(dayjs.isDayjs(third), true);
  assert.equal(third.format('YYYY-MM-DD'), '2021-01-01');
  assert.equal(third.isSame(dayjs('2021-01-01')), true);
});
