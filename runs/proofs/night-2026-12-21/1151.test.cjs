const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz Europe/Berlin gives 14:17 and a +2h offset for 2020-08-04T12:17:00Z', () => {
  const berlin = dayjs('2020-08-04T12:17:00Z').tz('Europe/Berlin');
  assert.equal(berlin.format('YYYY/MM/DD HH:mm'), '2020/08/04 14:17');
  assert.equal(berlin.utcOffset(), 120);
  assert.equal(berlin.hour(), 14);
  assert.equal(berlin.valueOf(), Date.parse('2020-08-04T12:17:00Z'));
  const fromUtcMode = dayjs.utc('2020-08-04T12:17:00Z').tz('Europe/Berlin');
  assert.equal(fromUtcMode.format('YYYY/MM/DD HH:mm'), '2020/08/04 14:17');
});
