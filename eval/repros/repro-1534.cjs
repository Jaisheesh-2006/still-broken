const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));
const got=dayjs('2021-03-13T16:00:00.000Z').utcOffset(-4).utcOffset(-4).format('h:mm A');
console.log(require('dayjs/package.json').version,got==='12:00 PM'?'PASS':'FAIL','got='+got,'expected=12:00 PM')
