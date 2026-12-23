const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const calendar = require('dayjs/plugin/calendar');

dayjs.extend(calendar);

test('calendar formats a date relative to today (16/11/2020)', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-11-16T12:00:00Z') });

  const formats = {
    sameDay: '[Today]',
    nextDay: '[Tomorrow]',
    nextWeek: 'dddd',
    lastDay: '[Yesterday]',
    lastWeek: '[Last] dddd',
    sameElse: 'DD/MM/YYYY'
  };
  const cases = [
    ['2020-11-17', 'Tomorrow'],
    ['2020-11-15', 'Yesterday'],
    ['2020-11-18', 'Wednesday'],
    ['2020-11-19', 'Thursday'],
    ['2020-11-14', 'Last Saturday'],
    ['2020-12-25', '25/12/2020']
  ];

  const actual = cases.map(([date]) => dayjs(date).calendar(dayjs(), formats));
  const expected = cases.map(([, text]) => text);

  assert.deepEqual(actual, expected);
});
