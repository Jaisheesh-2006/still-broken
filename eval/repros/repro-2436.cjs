process.env.TZ='Etc/GMT-2';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/advancedFormat'));
const r=dayjs('2023-09-01T08:12:16.468+00:00').format('x'),r2=dayjs('2020-03-25T02:53:51.259Z').format('x');console.log(r,r2,r==='1693555936468'&&r2==='1585104831259'?'PASS':'FAIL');
