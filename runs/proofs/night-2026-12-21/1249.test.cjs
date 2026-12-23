const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs().tz().toDate() with default Asia/Shanghai is the same instant as dayjs()', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-04T15:45:37+01:00') });

  const format = 'ddd MMM DD YYYY HH:mm:ss';
  const plain = dayjs(dayjs().toDate()).tz('Europe/Paris').format(format);

  dayjs.tz.setDefault('Asia/Shanghai');

  const zoned = dayjs(dayjs().tz().toDate()).tz('Europe/Paris').format(format);

  assert.equal(plain, 'Fri Dec 04 2020 15:45:37');
  assert.equal(zoned, 'Fri Dec 04 2020 15:45:37');
});
