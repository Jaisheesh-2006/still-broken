const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));dayjs.extend(require('dayjs/plugin/timezone'));
const got=dayjs('2023-03-23T10:23:09Z').tz('Europe/Dublin').minute(0).format('YYYY-MM-DDTHH:mm:ssZ');
console.log(require('dayjs/package.json').version,got==='2023-03-23T10:00:09+00:00'?'PASS':'FAIL','got='+got,'expected=2023-03-23T10:00:09+00:00')
