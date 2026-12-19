console.log('tzOffset(host)',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');for(const p of ['advancedFormat','customParseFormat','weekYear','weekOfYear','isoWeek','isoWeeksInYear'])dayjs.extend(require('dayjs/plugin/'+p));
const r=dayjs('2020-12','YYYY-ww',true).format('YYYY-ww');console.log(r,r==='2020-12'?'PASS':'FAIL');
