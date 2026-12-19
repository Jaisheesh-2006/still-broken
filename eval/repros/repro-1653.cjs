const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/isoWeek'));
const got=dayjs('random srting').isoWeekday();
console.log(require('dayjs/package.json').version,Number.isNaN(got)?'PASS':'FAIL','got='+got,'expected=NaN')
