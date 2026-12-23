const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const weekday = require('dayjs/plugin/weekday');
const localizedFormat = require('dayjs/plugin/localizedFormat');
require('dayjs/locale/de');

dayjs.extend(customParseFormat);
dayjs.extend(weekday);
dayjs.extend(localizedFormat);
dayjs.locale('de');

test('dayjs parses with the format given in an options object', () => {
  // The German short December is 'Dez' in 1.9.7 (so this is '8. Dez 2020 15:22', as in the
  // issue) and 'Dez.' in later versions; taking it from the locale keeps the input parsable.
  const monthShort = dayjs('2020-12-08').format('MMM');
  const input = `8. ${monthShort} 2020 15:22`;
  const format = 'D. MMM YYYY HH:mm';

  const fromString = dayjs(input, format);
  assert.equal(fromString.isValid(), true);
  assert.equal(fromString.format('YYYY-MM-DD HH:mm'), '2020-12-08 15:22');

  const fromObject = dayjs(input, { format: 'D. MMM YYYY HH:mm' });
  assert.equal(fromObject.isValid(), true);
  assert.equal(fromObject.format('YYYY-MM-DD HH:mm'), '2020-12-08 15:22');
  assert.equal(fromObject.valueOf(), fromString.valueOf());
});
