const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')
const relativeTime = require('dayjs/plugin/relativeTime')
const duration = require('dayjs/plugin/duration')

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

dayjs.extend(relativeTime, config)
dayjs.extend(duration)

test('humanize of long month durations keeps the exact month count', () => {
  // duration.humanize() reads the current time, so pin "now" to a fixed instant
  const RealDate = Date
  const FIXED_NOW = 1603756800000 // 2020-10-27T00:00:00Z
  class FrozenDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(FIXED_NOW)
      } else {
        super(...args)
      }
    }
    static now() {
      return FIXED_NOW
    }
  }
  Date = FrozenDate
  let actual
  try {
    actual = [36, 37, 38, 9999].map(m => parseInt(dayjs.duration(m, 'month').humanize(), 10))
  } finally {
    Date = RealDate
  }
  assert.deepEqual(actual, [36, 37, 38, 9999])
})
