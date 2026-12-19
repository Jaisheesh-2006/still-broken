process.env.TZ = 'Europe/Berlin' // Git Bash does not pass TZ to node.exe
console.log('tz', Intl.DateTimeFormat().resolvedOptions().timeZone, 'offsetMin', new Date().getTimezoneOffset())
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/customParseFormat'))
require('dayjs/locale/de')
dayjs.locale('de')
const F = 'D. MMM YYYY HH:mm'
// input built from the installed de locale ("8. Dez 2020 15:22" in 1.9.7, "8. Dez. 2020 15:22" in newer locale files)
const input = dayjs('2020-12-08T15:22:00').format(F)
const ctl = dayjs(input, F)
const d = dayjs(input, { format: F })
console.log(JSON.stringify(input), 'string-format', ctl.isValid() ? ctl.format('YYYY-MM-DD HH:mm') : 'Invalid Date', '| object-format', d.isValid() ? d.format('YYYY-MM-DD HH:mm') : 'Invalid Date',
  d.isValid() && d.format('YYYY-MM-DD HH:mm') === '2020-12-08 15:22' ? 'PASS' : 'FAIL')
