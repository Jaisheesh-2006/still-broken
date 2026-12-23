const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test('diff does not throw after customParseFormat parse then utcOffset(-240, true)', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-06-18T12:00:00Z') });
  const dateTime = dayjs('2021-06-18', 'YYYY-MM-DD').utcOffset(-240, true);
  const now = dayjs().utcOffset(-240);
  assert.doesNotThrow(() => dateTime.diff(now, 'days'));
});
