process.env.TZ='America/Los_Angeles';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));dayjs.extend(require('dayjs/plugin/timezone'));
const r=new Date(dayjs.tz(new Date('2024-11-03T23:00:00Z').getTime(),'UTC').startOf('day').valueOf()).toISOString();console.log(r,r==='2024-11-03T00:00:00.000Z'?'PASS':'FAIL');
