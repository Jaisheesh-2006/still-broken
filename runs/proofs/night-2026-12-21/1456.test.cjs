const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('isAfter works with dayjs.tz dates in Europe/Berlin', () => {
  if (typeof dayjs.tz.setDefault === 'function') {
    dayjs.tz.setDefault('Europe/Berlin');
  }

  const before = dayjs.tz('01.03.2021 21:00:00', 'DD.MM.YYYY HH:mm', 'Europe/Berlin');
  const after = dayjs.tz('01.03.2021 21:30:00', 'DD.MM.YYYY HH:mm', 'Europe/Berlin');

  assert.equal(after.isAfter(before), true);
  assert.equal(before.isAfter(after), false);
});
