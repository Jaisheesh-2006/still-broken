process.env.TZ = 'Europe/London' // Git Bash does not pass TZ to node.exe
console.log('tz', Intl.DateTimeFormat().resolvedOptions().timeZone, 'offsetMin', new Date().getTimezoneOffset())
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/customParseFormat'))
const d = dayjs('2018-04-01 00:01:00 +0000', 'YYYY-MM-DD HH:mm:ss ZZ', true)
console.log('isValid', d.isValid(), d.isValid() ? d.toISOString() : '', d.isValid() && d.toISOString() === '2018-04-01T00:01:00.000Z' ? 'PASS' : 'FAIL')
