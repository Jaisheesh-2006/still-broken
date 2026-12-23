const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict parsing of month-year and 12-hour time is valid on the 31st', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-31T12:00:00Z') });

  assert.equal(dayjs('March-2021', 'MMMM-YYYY').isValid(), true);
  assert.equal(dayjs('10:00:00 AM', 'hh:mm:ss A').isValid(), true);

  assert.equal(dayjs('March-2021', 'MMMM-YYYY', true).isValid(), true);
  assert.equal(dayjs('10:00:00 AM', 'hh:mm:ss A', true).isValid(), true);

  assert.equal(dayjs('April-2021', 'MMMM-YYYY', true).isValid(), true);
  assert.equal(dayjs('February-2021', 'MMMM-YYYY', true).isValid(), true);
});
