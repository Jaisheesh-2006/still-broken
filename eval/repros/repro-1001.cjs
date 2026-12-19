process.env.TZ = 'America/Vancouver' // Git Bash does not pass TZ to node.exe
console.log('tz', Intl.DateTimeFormat().resolvedOptions().timeZone, 'offsetMin', new Date().getTimezoneOffset())
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/utc'))
dayjs.extend(require('dayjs/plugin/timezone'))
const s = dayjs.tz('2020-03-08', 'America/Vancouver').set('hour', 12).set('minute', 30).format()
console.log(s, s === '2020-03-08T12:30:00-07:00' ? 'PASS' : 'FAIL')
