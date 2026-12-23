const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const minMax = require('dayjs/plugin/minMax');

dayjs.extend(minMax);

test('dayjs.max and dayjs.min return a dayjs instance for spread and array', () => {
  const dates = [dayjs()];

  ['max', 'min'].forEach((name) => {
    assert.equal(dayjs.isDayjs(dayjs[name](dates)), true);
    assert.equal(dayjs.isDayjs(dayjs[name](...dates)), true);
    assert.equal(dayjs[name](...dates), dayjs[name](dates));
  });
});
