const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/weekOfYear'));

test('dayjs("2021").day(1).week(1) is 2020-12-28', () => {
  const result = dayjs('2021').day(1).week(1);
  assert.equal(result.format('YYYY-MM-DD'), '2020-12-28');
});
