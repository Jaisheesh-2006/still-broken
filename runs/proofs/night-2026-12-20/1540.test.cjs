const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test('diff works after customParseFormat parse and utcOffset(-240, true)', () => {
  const dateTime = dayjs('2021-06-18', 'YYYY-MM-DD').utcOffset(-240, true);
  const now = dayjs('2021-06-18').utcOffset(-240);
  assert.doesNotThrow(() => dateTime.diff(now, 'days'));
});
