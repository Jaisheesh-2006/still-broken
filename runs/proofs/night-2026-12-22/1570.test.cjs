const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('applying locale en after tz() with a 0-offset zone keeps the time', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2021-07-08T12:00:00Z') });
  const now = dayjs();
  ['UTC', 'GMT'].forEach((zone) => {
    const zoned = now.tz(zone);
    const withLocale = zoned.locale('en');
    assert.equal(withLocale.unix(), now.unix(), `${zone}: unix changed`);
    assert.equal(withLocale.format(), now.utc().format(), `${zone}: differs from utc()`);
    assert.equal(withLocale.format(), zoned.format(), `${zone}: format changed by locale`);
  });
});
