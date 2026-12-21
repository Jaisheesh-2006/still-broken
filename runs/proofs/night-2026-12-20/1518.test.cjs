const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf("day") in Europe/Budapest is not the wrong value 1:00:00 GMT+01:00 from the issue', () => {
  const date = dayjs(1615997700000).tz('Europe/Budapest');
  const wrong = new Date('Wednesday, 17 March 2021 1:00:00 GMT+01:00').getTime() / 1000;

  const _startOfDay = date.startOf('day').unix();

  assert.notEqual(_startOfDay, wrong);
});
