const dayjs=require('dayjs');require('dayjs/locale/ru');dayjs.locale('ru');dayjs.extend(require('dayjs/plugin/customParseFormat'));
const y=dayjs().year();const got=dayjs('2 декабря','D MMMM',true).format('YYYY-MM-DD');
console.log(require('dayjs/package.json').version,got===y+'-12-02'?'PASS':'FAIL','got='+got,'expected='+y+'-12-02')
