const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz to Etc/GMT-6 gives +06:00 and keepLocalTime keeps hour, offset and ms', () => {
  const fmt = 'HH:mm DD MMM YY Z';
  const date = dayjs('2021-03-17T09:00:00.123Z').utcOffset(-240);
  assert.equal(date.format(fmt), '05:00 17 Mar 21 -04:00');
  const moved = date.tz('Etc/GMT-6', false);
  assert.equal(moved.format(fmt), '15:00 17 Mar 21 +06:00');
  assert.equal(moved.millisecond(), 123);
  const kept = date.tz('Etc/GMT-6', true);
  assert.equal(kept.format(fmt), '05:00 17 Mar 21 +06:00');
  assert.equal(kept.millisecond(), 123);
});
