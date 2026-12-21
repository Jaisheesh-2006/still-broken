const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('issue 1380: tz startOf(day) and ZZ use the America/New_York offset on any system zone', () => {
  const timeZone = 'America/New_York';
  const time = new Date('2020-10-25T15:14:00-04:00');

  const startOfDay = dayjs.tz(time, timeZone).startOf('day').toDate();
  const midnight = dayjs.tz(time, timeZone).hour(0).minute(0).second(0).millisecond(0).toDate();
  const rfc822 = dayjs.tz(time, timeZone).format('ddd, DD MMM YYYY HH:mm:ss ZZ');
  const fromRfc822 = new Date(rfc822);

  assert.equal(time.toISOString(), '2020-10-25T19:14:00.000Z');
  assert.equal(startOfDay.toISOString(), '2020-10-25T04:00:00.000Z');
  assert.equal(midnight.toISOString(), '2020-10-25T04:00:00.000Z');
  assert.equal(rfc822, 'Sun, 25 Oct 2020 15:14:00 -0400');
  assert.equal(fromRfc822.toISOString(), '2020-10-25T19:14:00.000Z');
});
