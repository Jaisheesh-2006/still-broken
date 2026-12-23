const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('const demo = new dayjs.Dayjs() and new dayjs() do not throw', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  assert.doesNotThrow(() => {
    const demo = new dayjs.Dayjs();
    return demo;
  });
  assert.doesNotThrow(() => {
    const demo = new dayjs();
    return demo;
  });
});
