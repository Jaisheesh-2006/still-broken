process.env.TZ='UTC';console.log('tzOffset',new Date(2024,0,1).getTimezoneOffset());
const dayjs=require('dayjs');dayjs.extend(require('dayjs/plugin/utc'));const d=dayjs.utc('2026-01-01T12:00:00Z').utcOffset('+00:15');console.log(d.utcOffset(),d.format(),d.utcOffset()===15?'PASS':'FAIL');
