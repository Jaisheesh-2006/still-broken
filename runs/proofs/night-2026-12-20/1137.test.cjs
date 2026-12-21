const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

test('duration humanize with MM threshold up to 9999 outputs the exact amount of months', () => {
  const config = {
    thresholds: [
      { l: 's', r: 59, d: 'second' },
      { l: 'm', r: 59 },
      { l: 'mm', r: 59, d: 'minute' },
      { l: 'h', r: 23 },
      { l: 'hh', r: 23, d: 'hour' },
      { l: 'd', r: 29 },
      { l: 'dd', r: 29, d: 'day' },
      { l: 'M', r: 1 },
      { l: 'MM', r: 9999, d: 'month' }
    ]
  }
  dayjs.extend(require('dayjs/plugin/relativeTime'), config)
  dayjs.extend(require('dayjs/plugin/duration'))

  const outputs = [36, 37, 38, 9999].map(n => dayjs.duration(n, 'month').humanize())
  const amounts = outputs.map(text => {
    const match = /^(\d+) months$/.exec(text)
    return match ? Number(match[1]) : text
  })

  assert.deepEqual(amounts, [36, 37, 38, 9999])
})
