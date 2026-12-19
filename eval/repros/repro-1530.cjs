const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/objectSupport'));dayjs.extend(require('dayjs/plugin/utc'));
const t='2021-02-28 19:40:10';const got=dayjs.utc(dayjs(t)).toISOString(),exp=dayjs(t).toISOString();
console.log(require('dayjs/package.json').version,got===exp?'PASS':'FAIL','got='+got,'expected='+exp)
