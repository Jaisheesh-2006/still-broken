const dayjs = require('dayjs')
let r
try {
  dayjs().locale('en', { weekStart: 1 }).valueOf()
  r = dayjs('2020-12-07').format('DD MM YYYY')
} catch (e) { r = 'THROW ' + e.message }
console.log(r, r === '07 12 2020' ? 'PASS' : 'FAIL')
