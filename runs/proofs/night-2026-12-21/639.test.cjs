const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('set("month", number).set("year", number) matches string arguments', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  const now = dayjs();
  const expMonth = now.month();
  const expYear = now.year();
  assert.equal(typeof expMonth, 'number');
  assert.equal(typeof expYear, 'number');
  const expirationDate = dayjs()
    .set('month', expMonth)
    .set('year', expYear)
    .format('MMMM, YYYY');
  const fromStrings = dayjs()
    .set('month', String(expMonth))
    .set('year', String(expYear))
    .format('MMMM, YYYY');
  assert.equal(expirationDate, now.format('MMMM, YYYY'));
  assert.equal(expirationDate, fromStrings);
});
