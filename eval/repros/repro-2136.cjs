const dayjs=require('dayjs');const F=['DD-MM-YYYY','DD.MM.YYYY'];dayjs('22.11.2022',F);
const got=JSON.stringify(Object.keys(F));
console.log(require('dayjs/package.json').version,got==='["0","1"]'?'PASS':'FAIL','got='+got,'expected=["0","1"]')
