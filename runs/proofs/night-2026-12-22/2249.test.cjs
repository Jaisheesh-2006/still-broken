const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/locale/ru');
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('D MMMM with ru locale keeps the current year for every month', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2023-03-15T12:00:00Z') });
  const cases = [
    ['2 января', '2023-01-02'],
    ['2 ноября', '2023-11-02'],
    ['2 декабря', '2023-12-02']
  ];
  cases.forEach((item) => {
    const parsed = dayjs(item[0], 'D MMMM', 'ru', true);
    assert.equal(parsed.format('YYYY-MM-DD'), item[1]);
  });
});
