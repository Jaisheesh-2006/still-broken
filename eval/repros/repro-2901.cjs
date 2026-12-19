process.env.TZ='America/New_York';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/customParseFormat'));
// #2901 case
const r=dayjs('600','Hmm').format('h:mm A');console.log('#2901:',r,r==='6:00 AM'?'PASS':'FAIL');
// #2714 case (same single-digit H + mm, no separator)
const h=dayjs('20240726 931','YYYYMMDD Hmm').hour(),v=dayjs('931','Hmm',true).isValid();console.log('#2714: hour',h,'strictValid',v,h===9&&v?'PASS':'FAIL');
