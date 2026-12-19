process.env.TZ='Europe/Berlin';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));
// #2459 case
const a=dayjs.utc('2022-10-01T11:34:02.02').format('SSS'),b=dayjs.utc('2022-10-01T11:34:02.2').format('SSS');
console.log('#2459:',a,b,a==='020'&&b==='200'?'PASS':'FAIL');
// #1923 case (same fractional-second parse, no Z, local)
const c=dayjs('2000-01-01T00:00:00.5').millisecond();console.log('#1923:',c,c===500?'PASS':'FAIL');
