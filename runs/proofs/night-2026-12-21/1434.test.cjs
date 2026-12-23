const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const localizedFormat = require('dayjs/plugin/localizedFormat');
require('dayjs/locale/de');

dayjs.extend(localizedFormat);

test('German locale shows "Feb." with the dot for format "Do MMM"', () => {
  const formatted = dayjs('2021-02-03T12:00:00Z').locale('de').format('Do MMM');
  assert.equal(formatted.slice(-4), 'Feb.');
});
