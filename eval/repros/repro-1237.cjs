const dayjs = require('dayjs')
const d = dayjs('0001-01-01', 'YYYY-MM-DD')
console.log('year', d.year(), d.year() === 1 ? 'PASS' : 'FAIL')
