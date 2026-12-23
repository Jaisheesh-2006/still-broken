const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
require('dayjs/locale/ru');

dayjs.extend(customParseFormat);

test('D MMMM with ru locale keeps the current year for every month, including декабря', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2023-06-15T12:00:00Z') });

  const parse = (input) => dayjs(input, 'D MMMM', 'ru').format('YYYY-MM-DD');

  assert.equal(parse('2 января'), '2023-01-02');
  assert.equal(parse('2 ноября'), '2023-11-02');
  assert.equal(parse('2 декабря'), '2023-12-02');
});
