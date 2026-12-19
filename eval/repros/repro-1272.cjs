process.env.TZ = 'America/New_York' // Git Bash does not pass TZ to node.exe
console.log('tz', Intl.DateTimeFormat().resolvedOptions().timeZone, 'offsetMin', new Date().getTimezoneOffset())
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/utc'))
dayjs.extend(require('dayjs/plugin/timezone'))
const n = dayjs(new Date(2020, 3, 1)).tz('America/New_York').daysInMonth()
console.log(n, n === 30 ? 'PASS' : 'FAIL')
