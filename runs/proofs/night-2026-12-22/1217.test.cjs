const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const utc = require('dayjs/plugin/utc');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(customParseFormat);
dayjs.extend(utc);
dayjs.extend(advancedFormat);
dayjs.extend(timezone);

test('strict parsing with an array of formats accepts 03-02-2001 10:00:00 AM', () => {
  const format = [
    'YYYY-MM-DD',
    'YYYY/MM/DD',
    'YYYY/MM/DD HH:mm:ss',
    'YYYY-MM-DD HH:mm:ss',
    'MM/DD/YYYY hh:mm:ss [A]',
    'MM-DD-YYYY hh:mm:ss [A]',
    'YYYY/MM/DD hh:mm:ss A',
    'YYYY-MM-DD hh:mm:ss A',
    'YYYY-MM-DDTHH:mm:ss',
    'YYYY/MM/DDTHH:mm:ss',
    'YYYY-MM-DDTHH:mm:ss[Z]',
    'YYYY/MM/DDTHH:mm:ss[Z]',
    'YYYY-MM-DDTHH:mm:ss.SSS',
    'YYYY/MM/DDTHH:mm:ss.SSS'
  ];
  assert.strictEqual(dayjs('03-02-2001 10:00:00 AM', format, true).isValid(), true);
});
