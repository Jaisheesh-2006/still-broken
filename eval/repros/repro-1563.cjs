const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.tz.setDefault('Australia/Sydney');const bad=[];
// every hour of 4 July 2021 Sydney (= 3 Jul 14:00Z .. 4 Jul 13:00Z), as dayjs().tz() would have been on the reporter's day
for(let h=0;h<24;h++){const d=dayjs(Date.UTC(2021,6,3,14+h)).tz();const got=d.add(3,'month').format('YYYY-MM-DD');if(got!=='2021-10-04')bad.push(d.format()+'->'+got)}
const now=dayjs().tz(),nowOk=now.add(3,'month').date()===now.date()||now.date()>28;
console.log(require('dayjs/package.json').version,bad.length===0&&nowOk?'PASS':'FAIL','got='+(bad.join(',')||'24/24 hours -> 2021-10-04'),'expected=2021-10-04')
