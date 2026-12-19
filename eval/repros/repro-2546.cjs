process.env.TZ='Asia/Shanghai';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');for(const p of ['utc','timezone','advancedFormat'])dayjs.extend(require('dayjs/plugin/'+p));
const d=dayjs(1704437980110).tz('Asia/Tokyo'),r=d.format('x');console.log('x=',r,'valueOf=',d.valueOf(),r==='1704437980110'?'PASS':'FAIL');
