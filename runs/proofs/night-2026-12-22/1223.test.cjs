const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const isBetween = require('dayjs/plugin/isBetween');

dayjs.extend(isBetween);

test('isBetween includes the start and end dates by default', () => {
  assert.equal(dayjs('2020-10-30').isBetween('2020-10-01', '2020-10-30'), true);
  assert.equal(dayjs('2020-10-01').isBetween('2020-10-01', '2020-10-30'), true);
});
