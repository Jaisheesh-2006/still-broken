const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz with keepLocalTime true retains the original hour and applies the new offset', () => {
  const date = dayjs('2021-03-17T09:00:00Z').utcOffset(-240);
  assert.equal(date.format('HH:mm DD MMM YY Z'), '05:00 17 Mar 21 -04:00');
  const kept = date.tz('Etc/GMT-6', true);
  assert.equal(kept.format('HH:mm DD MMM YY Z'), '05:00 17 Mar 21 +06:00');
});
