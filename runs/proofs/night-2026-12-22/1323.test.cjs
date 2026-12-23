const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('issue 1323: the +05:30 string formats the same whichever way it is parsed', () => {
  const input = '2021-01-29T05:24:00+05:30';
  const pattern = 'DD/MM/YYYY h:mm A';
  const plain = dayjs(input);
  const withFormat = dayjs(input, 'YYYY-MM-DD[T]HH:mm:ssZ');
  assert.equal(withFormat.isValid(), true);
  assert.equal(withFormat.valueOf(), plain.valueOf());
  assert.equal(withFormat.format(pattern), plain.format(pattern));
});
