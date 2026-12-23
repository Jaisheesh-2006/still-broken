const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

require('dayjs/locale/zh-cn');
dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test("dayjs('18:40:44', 'HH:mm:ss') is valid in every parse mode", () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-08T04:00:00Z') });
  const fmt = 'YYYY-MM-DD HH:mm:ss';
  const expected = '2020-12-08 18:40:44';

  const plain = dayjs('18:40:44', 'HH:mm:ss');
  assert.equal(plain.isValid(), true);
  assert.equal(plain.format(fmt), expected);
  assert.equal(plain.$y, 2020);
  assert.equal(plain.$M, 11);
  assert.equal(plain.$D, 8);
  assert.equal(plain.$W, 2);
  assert.equal(plain.$H, 18);
  assert.equal(plain.$m, 40);
  assert.equal(plain.$s, 44);
  assert.equal(plain.$ms, 0);

  const strict = dayjs('18:40:44', 'HH:mm:ss', true);
  assert.equal(strict.isValid(), true);
  assert.equal(strict.format(fmt), expected);

  const withLocale = dayjs('18:40:44', 'HH:mm:ss', 'zh-cn');
  assert.equal(withLocale.isValid(), true);
  assert.equal(withLocale.$L, 'zh-cn');
  assert.equal(withLocale.format(fmt), expected);

  const fromArray = dayjs('18:40:44', ['YYYY-MM-DD', 'HH:mm:ss']);
  assert.equal(fromArray.isValid(), true);
  assert.equal(fromArray.format(fmt), expected);

  const utc = dayjs.utc('18:40:44', 'HH:mm:ss');
  assert.equal(utc.isValid(), true);
  assert.equal(utc.format(fmt), expected);
  assert.equal(utc.$H, 18);

  const hourOnly = dayjs('18', 'HH');
  assert.equal(hourOnly.isValid(), true);
  assert.equal(hourOnly.format(fmt), '2020-12-08 18:00:00');
});
