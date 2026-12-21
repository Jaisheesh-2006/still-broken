const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('customParseFormat parses pm with a for 12:00pm and 1:00pm alike', () => {
  const noon = dayjs('May 17, 2021 12:00pm', 'MMMM D, YYYY H:mma', true).isValid();
  const onePm = dayjs('May 17, 2021 1:00pm', 'MMMM D, YYYY H:mma', true).isValid();
  assert.equal(noon, true);
  assert.equal(onePm, true);
});
