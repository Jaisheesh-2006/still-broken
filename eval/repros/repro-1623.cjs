const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/duration'));
const day=dayjs();const m=day.add(dayjs.duration({days:1}));
const ok=m.isValid()&&m.diff(day,'day')===1;
console.log(require('dayjs/package.json').version,ok?'PASS':'FAIL','got='+day.format()+' -> '+m.format(),'expected=valid date one day later')
