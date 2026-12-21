const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('strict HH:mm:ss validation (issue 1488)', () => {
  // case 1 should be returned `true`
  assert.equal(dayjs("20:22:51", " HH:mm:ss ", true).isValid(), true);
  // case 2 should be returned `false`
  assert.equal(dayjs("20:22:61", " HH:mm:ss ", true).isValid(), false);
});
