const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test('diff after parse + utcOffset(-240, true) matches the $x = {} workaround', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-06-18T12:00:00Z') });
  const now = dayjs().utcOffset(-240);

  const workaround = dayjs('2021-06-18', 'YYYY-MM-DD').utcOffset(-240, true);
  workaround.$x = {};
  const expected = workaround.diff(now, 'days');

  const dateTime = dayjs('2021-06-18', 'YYYY-MM-DD').utcOffset(-240, true);
  const actual = (() => {
    try {
      return dateTime.diff(now, 'days');
    } catch (e) {
      return e.message;
    }
  })();

  assert.equal(actual, expected);
});
