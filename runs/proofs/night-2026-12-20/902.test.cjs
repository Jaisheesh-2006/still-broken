const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('strict D.M.YYYY parses both single and double digit day/month', () => {
  const single = dayjs('1.1.2020', 'D.M.YYYY', true);
  assert.equal(single.isValid(), true);
  assert.equal(single.format('D.M.YYYY'), '1.1.2020');

  const double = dayjs('01.01.2020', 'D.M.YYYY', true);
  assert.equal(double.isValid(), true);
  assert.equal(double.format('DD.MM.YYYY'), '01.01.2020');

  const issue = dayjs('01.02.2020', 'D.M.YYYY', true);
  assert.equal(issue.isValid(), true);
  assert.equal(issue.format('DD.MM.YYYY'), '01.02.2020');
});
