const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

// Issue: dayjs must behave like moment. Moment clamps the day when the month is set.
test('Set month after set date 30 clamps to the end of February', () => {
  const start = dayjs('2018-01-01T00:00:00.000Z').set('date', 30);
  assert.equal(start.valueOf(), Date.UTC(2018, 0, 30));
  const result = start.set('month', 1);
  assert.equal(result.valueOf(), Date.UTC(2018, 1, 28));
});
