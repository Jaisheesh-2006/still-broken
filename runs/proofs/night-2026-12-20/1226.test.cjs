const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

dayjs.extend(require('dayjs/plugin/calendar'))

test('calendar() labels dates relative to today (16/11/2020) as the issue expects', () => {
  const formats = {
    sameDay: '[Today]',
    nextDay: '[Tomorrow]',
    nextWeek: 'dddd',
    lastDay: '[Yesterday]',
    lastWeek: '[Last] dddd',
    sameElse: 'DD/MM/YYYY'
  }
  const today = dayjs('2020-11-16T12:00:00')
  const cases = [
    ['2020-11-17T12:00:00', 'Tomorrow'],
    ['2020-11-15T12:00:00', 'Yesterday'],
    ['2020-11-18T12:00:00', 'Wednesday'],
    ['2020-11-19T12:00:00', 'Thursday'],
    ['2020-11-14T12:00:00', 'Last Saturday'],
    ['2020-11-01T12:00:00', '01/11/2020']
  ]
  cases.forEach(([date, expected]) => {
    assert.equal(today.calendar(dayjs(date), formats), expected, date)
  })
})
