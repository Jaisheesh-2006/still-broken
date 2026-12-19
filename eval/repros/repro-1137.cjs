const dayjs = require('dayjs')
const config = { thresholds: [
  { l: 's', r: 59, d: 'second' }, { l: 'm', r: 59 }, { l: 'mm', r: 59, d: 'minute' },
  { l: 'h', r: 23 }, { l: 'hh', r: 23, d: 'hour' }, { l: 'd', r: 29 }, { l: 'dd', r: 29, d: 'day' },
  { l: 'M', r: 1 }, { l: 'MM', r: 9999, d: 'month' }] }
dayjs.extend(require('dayjs/plugin/relativeTime'), config)
dayjs.extend(require('dayjs/plugin/duration'))
const out = [36, 37, 38, 9999].map(n => dayjs.duration(n, 'month').humanize())
console.log(out.join(' | '), out.join('|') === '36 months|37 months|38 months|9999 months' ? 'PASS' : 'FAIL')
