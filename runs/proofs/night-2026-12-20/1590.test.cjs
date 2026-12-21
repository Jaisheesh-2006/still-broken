const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('calendar loop from the issue walks from startDay to endDay and ends', () => {
  const calendar = [];
  const today = dayjs('2021-08-15');
  const startDay = today.clone().startOf('month').startOf('week');
  const endDay = today.clone().endOf('month').endOf('week');

  let day = startDay.clone().subtract(1, 'day');
  let guard = 0;

  while (day.isBefore(endDay, 'day') && guard < 20) {
    guard += 1;
    calendar.push(
      Array(7)
        .fill(0)
        .map(() => day.add(1, 'day').clone())
    );
  }

  assert.ok(calendar.length > 0);
  calendar.forEach((week) => assert.equal(week.length, 7));

  const lastWeek = calendar[calendar.length - 1];
  const lastCell = lastWeek[lastWeek.length - 1];
  assert.equal(lastCell.format('YYYY-MM-DD'), endDay.format('YYYY-MM-DD'));
});
