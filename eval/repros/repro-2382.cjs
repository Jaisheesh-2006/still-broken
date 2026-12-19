process.env.TZ='Asia/Seoul';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/customParseFormat'));
const a=dayjs('230701','YYMMDD').startOf('day').format('YYYY-MM-DD'),b=dayjs('230702','YYMMDD').format('YYMMDD');
console.log(a,b,a==='2023-07-01'&&b==='230702'?'PASS':'FAIL');
