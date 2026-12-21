const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/minMax'));

test('dayjs.max and dayjs.min return the date for spread and array arguments', () => {
  const dates = [dayjs()];

  for (const name of ['max', 'min']) {
    const spread = dayjs[name](...dates);
    const array = dayjs[name](dates);

    assert.notEqual(spread, null, `dayjs.${name}(...dates) should not be null`);
    assert.ok(dayjs.isDayjs(array), `dayjs.${name}(dates) should be a dayjs instance`);
    assert.ok(dayjs.isDayjs(spread), `dayjs.${name}(...dates) should be a dayjs instance`);
    assert.equal(array.valueOf(), dates[0].valueOf());
    assert.equal(spread.valueOf(), dates[0].valueOf());
  }
});
