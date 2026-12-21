const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('diff in months is additive across a split date range', () => {
  const first = dayjs('2020-02-14').diff(dayjs('2020-02-01'), 'month', true);
  const second = dayjs('2020-03-01').diff(dayjs('2020-02-14'), 'month', true);
  const whole = dayjs('2020-03-01').diff(dayjs('2020-02-01'), 'month', true);
  const sum = first + second;
  const gap = Math.abs(sum - whole);

  assert.equal(whole, 1);
  assert.ok(gap < 1e-9, `expected ${first} + ${second} to equal 1, got ${sum}`);
});
