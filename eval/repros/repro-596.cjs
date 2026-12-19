const dayjs = require('dayjs')
const d = dayjs('0001-01-01')
console.log('year', d.year(), d.year() === 1 ? 'PASS' : 'FAIL')
