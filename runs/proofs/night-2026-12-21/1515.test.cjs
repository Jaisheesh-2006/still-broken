const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('adding a one month duration moves to the same day next month', () => {
  const result = dayjs('2020-10-01').add(dayjs.duration(1, 'months'));
  assert.equal(result.format('YYYY-MM-DD'), '2020-11-01');
});
