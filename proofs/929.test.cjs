const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('strict parse of an offset differing from the local zone is not Invalid Date', () => {
  const format = "YYYY-MM-DD HH:mm:ss ZZ";
  const bad = dayjs("2018-04-01 00:01:00 -0200", format, true);
  assert.notEqual(String(bad.toDate()), "Invalid Date");
});
