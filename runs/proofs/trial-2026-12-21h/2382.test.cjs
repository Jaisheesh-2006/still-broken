const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(str, "YYMMDD") reads 230701 and 230702 as July 2023 dates', () => {
  const startDate = '230701';
  const endDate = '230702';

  const start = dayjs(startDate, 'YYMMDD').startOf('day');
  const end = dayjs(endDate, 'YYMMDD').endOf('day');

  assert.equal(start.format('YYMMDD'), '230701');
  assert.equal(end.format('YYMMDD'), '230702');
  assert.equal(start.format('YYYYMMDDTHH:mm:ss'), '20230701T00:00:00');
  assert.equal(end.format('YYYYMMDDTHH:mm:ss'), '20230702T23:59:59');
});
