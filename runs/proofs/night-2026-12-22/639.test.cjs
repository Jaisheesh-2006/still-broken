const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('set("month", number).set("year", number) keeps the month on day 31', () => {
  const cases = [
    { start: '2020-10-31', month: 3, year: 2021, expected: 'April, 2021' },
    { start: '2019-01-31', month: 1, year: 2020, expected: 'February, 2020' },
    { start: '2020-08-31', month: 5, year: 2022, expected: 'June, 2022' }
  ];
  const results = cases.map((c) => ({
    expected: c.expected,
    actual: dayjs(c.start).set('month', c.month).set('year', c.year).format('MMMM, YYYY')
  }));
  results.forEach((r) => {
    assert.equal(r.actual, r.expected);
  });
});
