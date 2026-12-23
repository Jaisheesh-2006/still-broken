const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

// Issue: dayjs must behave like moment for set(), also for edge dates and disallowed days.
// Moment clamps the day of month when the month or year is set; the day 30 comes from the issue.
const lastDay = (year, month) => new Date(Date.UTC(year, (month + 1), 0)).getUTCDate();
const clamped = (year, month) => Date.UTC(year, month, Math.min(30, lastDay(year, month)));

test('set date 30, then month and year, clamp the day like moment', () => {
  const start = dayjs('2016-01-01T00:00:00.000Z').set('date', 30);
  assert.equal(start.valueOf(), Date.UTC(2016, 0, 30));

  const feb = start.set('month', 1);
  assert.equal(feb.valueOf(), clamped(2016, 1));

  const year = feb.set('year', 2017);
  assert.equal(year.valueOf(), clamped(2017, 1));
});
