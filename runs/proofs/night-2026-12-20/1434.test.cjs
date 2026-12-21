const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/plugin/../locale/de');

test('real German locale shows the dot in "Feb." with Do MMM', () => {
  const d = dayjs('2021-02-03T12:00:00Z').locale('de');
  assert.equal(d.format('MMM'), 'Feb.');
  assert.equal(d.format('Do MMM'), '3. Feb.');
});
