const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/weekOfYear'));

test('days of the week holding 2021-01-01 are in week 1 and week(1) keeps them', () => {
  const monday = dayjs('2021').day(1);
  assert.equal(monday.toDate().toISOString(), '2020-12-28T00:00:00.000Z');
  assert.equal(monday.week(), 1);
  assert.equal(monday.week(1).toDate().toISOString(), '2020-12-28T00:00:00.000Z');

  [1, 2, 3, 4, 5, 6].forEach((weekday) => {
    const date = dayjs('2021').day(weekday);
    assert.equal(date.week(), 1);
    assert.equal(date.week(1).format('YYYY-MM-DD'), date.format('YYYY-MM-DD'));
  });
});
