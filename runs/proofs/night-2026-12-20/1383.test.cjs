const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));

test('format "z" gives CEST for Europe/Berlin on 2022-05-22 11:00 UTC', () => {
  const d = dayjs('2022-05-22T11:00:00Z').tz('Europe/Berlin');
  assert.equal(d.format('HH:mm zzz'), '13:00 Central European Summer Time');
  assert.equal(d.format('HH:mm z'), '13:00 CEST');
});
