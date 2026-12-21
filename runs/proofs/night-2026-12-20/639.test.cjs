const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('set("month", number).set("year", number) matches the string-argument result', () => {
  const base = dayjs('2019-06-15T00:00:00Z');
  const fromStrings = base.set('month', '11').set('year', '2021').format('MMMM, YYYY');
  const fromNumbers = base.set('month', 11).set('year', 2021).format('MMMM, YYYY');
  assert.equal(fromNumbers, fromStrings);
});
