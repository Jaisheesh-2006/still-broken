const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict customParseFormat parses a ZZ offset that differs from local', () => {
  const format = 'YYYY-MM-DD HH:mm:ss ZZ';
  const bad = dayjs('2018-04-01 00:01:00 -0200', format, true);
  assert.equal(bad.isValid(), true);
  assert.equal(bad.year(), 2018);
  assert.equal(bad.month(), 3);
  assert.equal(bad.date(), 1);
  assert.equal(bad.minute(), 1);
  assert.equal(bad.second(), 0);
  assert.equal(bad.millisecond(), 0);
  assert.equal(dayjs('2018-03-01 00:01:00 +0600', format, true).isValid(), true);
});
