const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('issue 1323: +05:30 ISO string keeps its own 5:24 clock time and day 29', () => {
  const input = '2021-01-29T05:24:00+05:30';
  const shifted = dayjs(input).utcOffset(330);
  assert.equal(shifted.isValid(), true);
  assert.equal(shifted.year(), 2021);
  assert.equal(shifted.date(), 29);
  assert.match(shifted.format('DD/MM/YYYY h:mm A'), /^29\/\d{2}\/2021 5:24 (AM|PM)$/);
});
