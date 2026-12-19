const dayjs=require('dayjs');require('dayjs/locale/ru');dayjs.locale('ru');dayjs.extend(require('dayjs/plugin/customParseFormat'));
const got=dayjs('11 декабря 2019','DD MMMM YYYY','ru').format('DD MMMM YYYY');
console.log(require('dayjs/package.json').version,got==='11 декабря 2019'?'PASS':'FAIL','got='+got,'expected=11 декабря 2019')
