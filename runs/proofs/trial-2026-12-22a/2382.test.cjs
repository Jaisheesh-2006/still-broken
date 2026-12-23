const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs(str, "YYMMDD") parses 230701 and 230702 as 2023-07-01 and 2023-07-02', () => {
  const startDate = '230701';
  const endDate = '230702';

  const start = dayjs(startDate, 'YYMMDD').startOf('day');
  const end = dayjs(endDate, 'YYMMDD').endOf('day');

  assert.equal(start.format('YYMMDD'), '230701');
  assert.equal(end.format('YYMMDD'), '230702');
  assert.equal(start.format('YYYY-MM-DDTHH:mm:ss'), '2023-07-01T00:00:00');
  assert.equal(end.format('YYYY-MM-DDTHH:mm:ss'), '2023-07-02T23:59:59');
});
