const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/duration'));
const got=dayjs('2020-10-01').add(dayjs.duration(1,'months')).format('YYYY-MM-DD');
console.log(require('dayjs/package.json').version,got==='2020-11-01'?'PASS':'FAIL','got='+got,'expected=2020-11-01')
