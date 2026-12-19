process.env.TZ = 'Europe/Paris' // Git Bash does not pass TZ to node.exe
console.log('tz', Intl.DateTimeFormat().resolvedOptions().timeZone, 'offsetMin', new Date().getTimezoneOffset())
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/utc'))
const obj = dayjs('2018-02-20T23:59:59.000Z')
const s = dayjs.utc(obj).toISOString()
console.log(s, s === '2018-02-20T23:59:59.000Z' ? 'PASS' : 'FAIL')
