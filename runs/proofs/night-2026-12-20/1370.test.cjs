const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz() keeps the DST offset -04:00 for 2020-10-30 in America/New_York', () => {
  const expected = '2020-10-30T14:00:00-04:00';
  const zone = 'America/New_York';
  const text = '2020-10-30 14:00:00';

  assert.equal(dayjs.tz(text, zone).format(), expected);
  assert.equal(dayjs.tz(text, zone).tz(zone).format(), expected);
  assert.equal(dayjs(dayjs.tz(text, zone)).tz(zone).format(), expected);

  // The input is parsed in the host zone, so the wall time is 14:00 only in New York.
  const viaLocal = dayjs(text).tz(zone).format();
  if (new Date(2020, 9, 30, 14).getTimezoneOffset() === 240) {
    assert.equal(viaLocal, expected);
  } else {
    assert.ok(viaLocal.endsWith('-04:00'), viaLocal);
  }
});
