const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/locale/de');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));
dayjs.extend(require('dayjs/plugin/localizedFormat'));

test('format("LT z") gives CEST instead of GMT+2 for 2022-05-22 11:00 UTC', () => {
  const raceDate = '2022-05-22T11:00:00Z';
  const out = dayjs(raceDate).tz('Europe/Berlin').locale('de').format('LT z');
  assert.notEqual(out, '13:00 GMT+2');
  assert.match(out, /^13:00 CEST$/);
});
