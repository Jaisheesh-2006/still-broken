const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

dayjs.extend(require('dayjs/plugin/utc'))
dayjs.extend(require('dayjs/plugin/timezone'))

test('add(1, "month") on a dayjs.tz date keeps the day of the month (#2564)', () => {
  dayjs.tz.setDefault('UTC')

  assert.equal(
    dayjs.tz('2024-01-15').add(1, 'month').toISOString(),
    '2024-02-15T00:00:00.000Z'
  )

  const zones = [
    'UTC',
    'America/Sao_Paulo',
    'America/New_York',
    'Europe/London',
    'Asia/Tokyo',
    'Australia/Sydney'
  ]
  zones.forEach((zone) => {
    assert.equal(
      dayjs.tz('2024-01-15', zone).add(1, 'month').format('YYYY-MM-DD HH:mm:ss'),
      '2024-02-15 00:00:00',
      zone
    )
    assert.equal(
      dayjs.tz('2024-01-31', zone).add(1, 'month').format('YYYY-MM-DD HH:mm:ss'),
      '2024-02-29 00:00:00',
      zone
    )
  })
})
