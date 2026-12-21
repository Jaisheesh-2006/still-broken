const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

dayjs.extend(require('dayjs/plugin/utc'))
dayjs.extend(require('dayjs/plugin/timezone'))

test('isSame prints "true" for two identical dayjs(str).tz(America/New_York) values', () => {
  const check = str => {
    const tz = 'America/New_York'
    const day1 = dayjs(str).tz(tz)
    const day2 = dayjs(str).tz(tz)
    return day1.isSame(day2)
  }

  assert.equal(String(check('2021-03-28T00:00:00Z')), 'true')
  assert.equal(String(check('2021-03-29T00:00:00Z')), 'true')
})
