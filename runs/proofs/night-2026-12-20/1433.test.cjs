const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/duration'));

test('duration between March 29th, 2020 and March 28th, 2021 is one year, not 12 months and 4 days', () => {
  const lockdown = dayjs('2020-03-29T00:00:00.000');
  const currentDate = dayjs('2021-03-28T01:04:05.709');
  const diff = currentDate.diff(lockdown);
  const diffDuration = dayjs.duration(diff);

  assert.notEqual(diffDuration.months(), 12);
  assert.equal(diffDuration.years(), 1);
});
