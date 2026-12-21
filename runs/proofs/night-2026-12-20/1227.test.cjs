const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('dayjs() constructor carries the default timezone set by dayjs.tz.setDefault', () => {
  dayjs.tz.setDefault('America/New_York');

  const d = dayjs('20/11/2020', 'DD/MM/YYYY');
  const viaTz = dayjs.tz('20/11/2020', 'DD/MM/YYYY', 'America/New_York');

  assert.equal(d.format('DD/MM/YYYY'), '20/11/2020');
  assert.equal(d.$x.$timezone, 'America/New_York');
  assert.equal(d.utcOffset(), viaTz.utcOffset());
  assert.equal(d.valueOf(), viaTz.valueOf());
});
