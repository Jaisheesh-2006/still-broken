const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test('dayjs.utc(datestring) gives the date in the string as UTC', () => {
  const datestring = '2021-05-18 10:30';
  const parsed = dayjs.utc(datestring);
  const asUtc = new Date(`${datestring.replace(' ', 'T')}:00Z`);
  assert.equal(parsed.isUTC(), true);
  assert.equal(parsed.valueOf(), asUtc.getTime());
  assert.equal(parsed.hour(), asUtc.getUTCHours());
  assert.equal(parsed.minute(), asUtc.getUTCMinutes());
  assert.equal(parsed.date(), asUtc.getUTCDate());
  assert.equal(parsed.toDate().getUTCHours(), asUtc.getUTCHours());
  assert.equal(parsed.utcOffset(), asUtc.getTimezoneOffset() * 0);
  assert.equal(dayjs.utc('datestring').isUTC(), true);
});
