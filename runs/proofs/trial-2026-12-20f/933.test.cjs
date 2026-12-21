const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs("02022000", "DDMMYYYY") formats as 02/02/2000', () => {
  assert.equal(dayjs('02022000', 'DDMMYYYY').format('DD/MM/YYYY'), '02/02/2000');
});
