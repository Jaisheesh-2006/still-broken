const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('YYMMDD string with format but no plugin keeps year, month and day', () => {
  const startDate = '230701';
  const endDate = '230702';

  assert.equal(dayjs(startDate, 'YYMMDD').startOf('day').format('YYMMDD'), '230701');
  assert.equal(dayjs(endDate, 'YYMMDD').endOf('day').format('YYMMDD'), '230702');
});
