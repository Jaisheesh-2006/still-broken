const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('dayjs() constructor uses the default timezone like dayjs.tz()', () => {
  dayjs.tz.setDefault('America/New_York');

  const viaTz = dayjs.tz('2020-11-20 00:00:00', 'America/New_York');
  const parsed = dayjs('20/11/2020', 'DD/MM/YYYY');

  assert.equal(parsed.utcOffset(), viaTz.utcOffset());
  assert.equal(parsed.valueOf(), viaTz.valueOf());
});
