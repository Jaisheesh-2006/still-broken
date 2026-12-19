process.env.TZ = 'America/Sao_Paulo' // Git Bash does not pass TZ to node.exe
console.log('tz', Intl.DateTimeFormat().resolvedOptions().timeZone, 'offsetMin', new Date().getTimezoneOffset())
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/customParseFormat'))
const s = dayjs('02022000', 'DDMMYYYY').format('DD/MM/YYYY')
console.log(s, s === '02/02/2000' ? 'PASS' : 'FAIL')
