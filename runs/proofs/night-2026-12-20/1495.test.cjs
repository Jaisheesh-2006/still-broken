const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/localizedFormat'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));

test('parsing post meridiem times with an array of formats', () => {
  const formats = ['LT', 'h:mm', 'hh', 'h a', 'h'];
  assert.equal(dayjs('3p', formats).format('LT'), '3:00 PM');
  assert.equal(dayjs('3:03 PM', formats).format('LT'), '3:03 PM');
});
