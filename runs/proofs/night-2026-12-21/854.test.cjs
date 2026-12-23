const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/locale/de');
require('dayjs/locale/de-ch');
require('dayjs/locale/it');
require('dayjs/locale/it-ch');
require('dayjs/locale/ar');
require('dayjs/locale/ar-ly');
require('dayjs/locale/lv');
require('dayjs/locale/mr');
require('dayjs/locale/sl');

dayjs.extend(require('dayjs/plugin/relativeTime'));

test('dayjs().locale(x).add(3, "day").fromNow() is ok, not throws, for every listed locale', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-03-10T12:00:00Z') });
  const names = ['de', 'de-ch', 'it', 'it-ch', 'ar', 'ar-ly', 'lv', 'mr', 'sl'];
  const expected = {};
  const actual = {};
  names.forEach((name) => {
    expected[name] = 'ok';
    try {
      dayjs().locale(name).add(3, 'day').fromNow();
      actual[name] = 'ok';
    } catch (e) {
      actual[name] = 'throws';
    }
  });
  assert.deepEqual(actual, expected);
});
