const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('calendar loop from the issue stops once day is no longer before endDay', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-08-15T12:00:00Z') });

  const calendar = [];
  const today = dayjs();
  const startDay = today.clone().startOf('month').startOf('week');
  const endDay = today.clone().endOf('month').endOf('week');

  const day = startDay.clone().subtract(1, 'day');

  // Same loop as the issue; the length bound only keeps a runaway loop from hanging the test.
  while (day.isBefore(endDay, 'day') && calendar.length < 1000) {
    calendar.push(
      Array(7)
        .fill(0)
        .map(() => day.add(1, 'day').clone())
    );
  }

  assert.equal(day.isBefore(endDay, 'day'), false);
});
