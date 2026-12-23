const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz Europe/Berlin formats 2020-08-04T12:17:00Z as 2020/08/04 14:17', () => {
  const result = dayjs('2020-08-04T12:17:00Z').tz('Europe/Berlin').format('YYYY/MM/DD HH:mm');
  assert.equal(result, '2020/08/04 14:17');
});
