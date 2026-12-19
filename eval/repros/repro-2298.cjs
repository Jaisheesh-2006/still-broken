const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.tz.setDefault('America/Toronto');const m='0001-01-01T00:00:00.000Z';const got=dayjs.tz(dayjs(m)).toISOString();
console.log(require('dayjs/package.json').version,got===m?'PASS':'FAIL','got='+got,'expected='+m)
