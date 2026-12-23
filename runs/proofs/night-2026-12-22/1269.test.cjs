const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const minMax = require('dayjs/plugin/minMax');

test('dayjs.max and dayjs.min return a dayjs instance for spread and array', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  dayjs.extend(minMax);
  const dates = [dayjs()];

  ['max', 'min'].forEach((name) => {
    const fromArray = dayjs[name](dates);
    const fromSpread = dayjs[name](...dates);
    assert.notEqual(fromArray, null);
    assert.notEqual(fromSpread, null);
    assert.equal(dayjs.isDayjs(fromArray), true);
    assert.equal(dayjs.isDayjs(fromSpread), true);
    assert.equal(fromSpread.isSame(fromArray), true);
  });
});
