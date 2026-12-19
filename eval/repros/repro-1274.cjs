const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/duration'))
const d1 = dayjs.duration(1, 'second'), d2 = dayjs.duration(2, 'second')
console.log('valueOf', d2.valueOf(), 'd2>d1', d2 > d1, (d2 > d1) === true ? 'PASS' : 'FAIL')
