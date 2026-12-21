const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs parses and formats YYMMDD round trip without plugins', () => {
  const startDate = '230701';
  const endDate = '230702';

  assert.equal(dayjs(startDate, 'YYMMDD').startOf('day').format('YYMMDD'), '230701');
  assert.equal(dayjs(endDate, 'YYMMDD').endOf('day').format('YYMMDD'), '230702');
});
