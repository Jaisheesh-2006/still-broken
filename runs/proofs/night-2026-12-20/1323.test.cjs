const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('issue 1323: ISO string with +05:30 offset formats with DD/MM/YYYY h:mm A', () => {
  const d = dayjs('2021-01-29T05:24:00+05:30');
  assert.equal(d.valueOf(), 1611878040000);
  assert.equal(d.format('DD/MM/YYYY h:mm A'), '28/01/2021 11:54 PM');
});
