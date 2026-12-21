const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));
dayjs.extend(require('dayjs/plugin/timezone'));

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

  const output = dayjs('03-02-2001 10:00:00 AM', format, true).isValid() ? 'True' : 'False';
  assert.equal(output, 'True');
});
