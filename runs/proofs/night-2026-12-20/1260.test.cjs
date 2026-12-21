const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('issue 1260: tz conversion respects DST', () => {
  const when = '2020-07-30T12:00:00+00:00';
  assert.equal(dayjs(when).tz('Europe/London').format('HH:mm Z'), '13:00 +01:00');
  assert.equal(dayjs(when).tz('America/New_York').format('HH:mm Z'), '08:00 -04:00');
});
