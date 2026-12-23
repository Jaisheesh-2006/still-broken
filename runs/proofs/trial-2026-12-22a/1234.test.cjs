const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test('slash date with Z converts to utc values like the dash date', () => {
  const works = dayjs('2020-11-20T19:01:03.775Z').utc();
  const slash = dayjs('2020/11/20T19:01:03.775Z').utc();
  const parts = (d) => [
    d.year(), d.month(), d.date(), d.hour(), d.minute(), d.second(), d.millisecond()
  ];
  const values = parts(slash);
  assert.equal(values.some((v) => Number.isNaN(v)), false);
  assert.deepEqual(values, parts(works));
});
