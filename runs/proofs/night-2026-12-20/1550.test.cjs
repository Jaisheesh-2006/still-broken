const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/isoWeek'));

test('isoWeek(n) keeps the year 2021 set by dayjs("21", "YY")', () => {
  const weeks = [
    [22, 'May 31, 2021', 'June 6, 2021'],
    [23, 'June 7, 2021', 'June 13, 2021'],
    [24, 'June 14, 2021', 'June 20, 2021'],
  ];
  for (const [week, start, end] of weeks) {
    const d = dayjs('21', 'YY').isoWeek(week);
    assert.equal(d.startOf('isoWeek').format('MMMM D, YYYY'), start, `start of week ${week}`);
    assert.equal(d.endOf('isoWeek').format('MMMM D, YYYY'), end, `end of week ${week}`);
  }
});
