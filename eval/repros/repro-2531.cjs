console.log('tzOffset(host)',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/duration'));
const s=dayjs('2023-12-20').startOf('day'),dur=dayjs.duration({seconds:1.5});
const a=s.add(dur.asMilliseconds(),'milliseconds'),b=s.add(dur);const x=a.diff(b);console.log('diff=',x,x===0?'PASS':'FAIL');
