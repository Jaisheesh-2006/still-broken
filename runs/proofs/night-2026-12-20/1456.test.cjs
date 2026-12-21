const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('isAfter works with dayjs.tz dates', () => {
  dayjs.tz.setDefault('Europe/Berlin');

  const before = dayjs.tz('01.03.2021 20:00:00', 'MM.DD.YYYY HH:mm', 'Europe/Berlin');
  const after = dayjs.tz('01.03.2021 20:30:00', 'MM.DD.YYYY HH:mm', 'Europe/Berlin'); // 30 minutes later

  assert.equal(after.isAfter(before), true);
  assert.equal(before.isAfter(after), false);
  assert.equal(before.format(), '2021-01-03T20:00:00+01:00');
  assert.equal(after.format(), '2021-01-03T20:30:00+01:00');
});
