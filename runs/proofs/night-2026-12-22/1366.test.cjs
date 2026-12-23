const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const weekOfYear = require('dayjs/plugin/weekOfYear');
const updateLocale = require('dayjs/plugin/updateLocale');

dayjs.extend(weekOfYear);
dayjs.extend(updateLocale);

test('the week holding 2021-01-01 is week 1, for any week start', () => {
  [0, 1, 2, 3, 4, 6].forEach((weekStart) => {
    dayjs.updateLocale('en', { weekStart });

    const first = dayjs('2021').startOf('week');
    const label = `weekStart ${weekStart}`;
    assert.equal(first.week(), 1, `${label}: week of ${first.format('YYYY-MM-DD')}`);
    assert.equal(
      first.week(1).format('YYYY-MM-DD'),
      first.format('YYYY-MM-DD'),
      `${label}: week(1) of ${first.format('YYYY-MM-DD')}`
    );

    const last = dayjs('2021').endOf('week').startOf('day');
    const lastDec = dayjs('2020-12-31');
    assert.equal(lastDec.week(), 1, `${label}: week of 2020-12-31`);
    assert.equal(last.week(1).format('YYYY-MM-DD'), last.format('YYYY-MM-DD'), label);
  });

  dayjs.updateLocale('en', { weekStart: 1 });
  assert.equal(dayjs('2021').day(1).week(1).format('YYYY-MM-DD'), '2020-12-28');
});
