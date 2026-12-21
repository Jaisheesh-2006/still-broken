const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('applying a locale after tz() with a 0-offset zone does not change the time', () => {
  const base = dayjs('2021-07-08T12:00:00Z');
  for (const zone of ['UTC', 'GMT']) {
    const zoned = base.tz(zone);
    const withLocale = zoned.locale('en');
    assert.equal(withLocale.format(), zoned.format(), zone + ': format changed after locale');
    assert.equal(withLocale.format(), base.utc().format(), zone + ': differs from utc()');
    assert.equal(withLocale.unix(), zoned.unix(), zone + ': unix changed after locale');

    const viaOther = base.tz('America/New_York').tz(zone);
    assert.equal(viaOther.locale('en').format(), viaOther.format(), zone + ' via other zone: format changed after locale');
  }
});
