process.env.TZ='America/Sao_Paulo';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));dayjs.extend(require('dayjs/plugin/timezone'));dayjs.tz.setDefault('UTC');
const r=dayjs.tz('2024-01-15').add(1,'month').toISOString();console.log(r,r==='2024-02-15T00:00:00.000Z'?'PASS':'FAIL');
