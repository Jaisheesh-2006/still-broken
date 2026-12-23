const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs().tz().toDate() with default Asia/Shanghai prints the same as dayjs().toDate()', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-04T15:45:37+01:00') });

  const plain = dayjs().toDate();

  dayjs.tz.setDefault('Asia/Shanghai');

  const zoned = dayjs().tz().toDate();

  assert.equal(zoned.toString(), plain.toString());
  assert.equal(zoned.getTime(), plain.getTime());
});
