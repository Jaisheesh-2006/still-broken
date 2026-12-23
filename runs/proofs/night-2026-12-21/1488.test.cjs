const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('issue 1488: strict isValid with " HH:mm:ss "', () => {
  const results = [
    dayjs('20:22:51', ' HH:mm:ss ', true).isValid(),
    dayjs('20:22:61', ' HH:mm:ss ', true).isValid()
  ];
  // Case 1 should be returned `true`, Case 2 should be returned `false`
  assert.deepEqual(results, [true, false]);
});
