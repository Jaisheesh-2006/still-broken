const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict D.M.YYYY parses both single and double digit days and months', () => {
  const single = dayjs('1.1.2020', 'D.M.YYYY', true);
  assert.equal(single.isValid(), true);
  assert.equal(single.format('YYYY-MM-DD'), '2020-01-01');

  const double = dayjs('01.02.2020', 'D.M.YYYY', true);
  assert.equal(double.isValid(), true);
  assert.equal(double.format('YYYY-MM-DD'), '2020-02-01');
});
