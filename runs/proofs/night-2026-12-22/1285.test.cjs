const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const weekday = require('dayjs/plugin/weekday');
const localizedFormat = require('dayjs/plugin/localizedFormat');
require('dayjs/locale/de');

test('dayjs parses with the format given in an options object', () => {
  dayjs.extend(customParseFormat);
  dayjs.extend(weekday);
  dayjs.extend(localizedFormat);
  dayjs.locale('de');

  // The German short month for December is 'Dez' or 'Dez.' depending on the dayjs version,
  // so take the spelling from the locale itself instead of hard-coding it.
  const shortDecember = dayjs('2020-12-08T12:00:00').format('MMM');
  const input = `8. ${shortDecember} 2020 15:22`;
  const pattern = 'D. MMM YYYY HH:mm';

  const fromString = dayjs(input, pattern);
  const fromObject = dayjs(input, { format: pattern });

  assert.equal(fromString.isValid(), true);
  assert.equal(fromObject.isValid(), true);
  assert.equal(fromObject.format('YYYY-MM-DD HH:mm'), '2020-12-08 15:22');
  assert.equal(fromObject.valueOf(), fromString.valueOf());
});
