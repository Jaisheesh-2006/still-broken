const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict parsing accepts month-year and 12-hour times that are valid', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-05-31T12:00:00Z') });

  const cases = [
    ['March-2021', 'MMMM-YYYY'],
    ['10:00:00 AM', 'hh:mm:ss A'],
    ['April-2021', 'MMMM-YYYY'],
    ['February-2021', 'MMMM-YYYY'],
    ['December-2021', 'MMMM-YYYY'],
    ['12:00:00 AM', 'hh:mm:ss A'],
    ['12:30:00 PM', 'hh:mm:ss A'],
    ['10:00:00 am', 'hh:mm:ss a'],
    ['09:15:00 PM', 'hh:mm:ss A']
  ];

  const failures = cases
    .filter((c) => dayjs(c[0], c[1], true).isValid() !== true)
    .map((c) => `${c[0]} / ${c[1]}`);

  assert.deepEqual(failures, []);
  assert.equal(dayjs('March-2021', 'MMMM-YYYY', true).isValid(), true);
  assert.equal(dayjs('10:00:00 AM', 'hh:mm:ss A', true).isValid(), true);
});
