const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/duration'));

test('March 29th, 2020 to March 28th, 2021 is less than 12 months and 0 years', () => {
  const lockdown = dayjs('2020-03-29T00:00:00.000');
  const currentDate = dayjs('2021-03-28T01:04:05.709');
  const diffDuration = dayjs.duration(currentDate.diff(lockdown));

  assert.equal(diffDuration.years(), 0);
  assert.ok(diffDuration.months() < 12, `months() was ${diffDuration.months()}`);
});
