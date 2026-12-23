const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('applying locale en after tz() with a 0-offset zone does not change the time', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-07-08T12:00:00Z') });
  const now = new dayjs();
  ['UTC', 'GMT'].forEach((zone) => {
    const zoned = now.tz(zone);
    const withLocale = zoned.locale('en');
    assert.equal(withLocale.unix(), zoned.unix(), `${zone}: unix changed by locale`);
    assert.equal(withLocale.format(), zoned.format(), `${zone}: format changed by locale`);
    assert.equal(withLocale.format(), now.utc().format(), `${zone}: differs from utc()`);
  });
});
