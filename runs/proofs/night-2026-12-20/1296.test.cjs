const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/weekday'));
dayjs.extend(require('dayjs/plugin/localeData'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/localizedFormat'));
dayjs.extend(require('dayjs/plugin/updateLocale'));
dayjs.extend(require('dayjs/plugin/utc'));

test('parses a date with a named day of the week (dddd)', () => {
  const input = 'Wednesday, December 30th 2020 (6:00 pm)';
  const format = 'dddd, MMMM Do YYYY (h:mm a)';
  const d = dayjs(input, format);
  assert.equal(d.isValid(), true);
  assert.equal(d.format(format), 'Wednesday, December 30th 2020 (6:00 pm)');
});
