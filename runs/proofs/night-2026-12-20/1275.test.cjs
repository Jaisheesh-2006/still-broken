const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz startOf("second") keeps the wall-clock time', () => {
  const start = dayjs
    .tz('2020-12-15T14:54:51.227', 'Europe/London')
    .startOf('second')
    .format();
  assert.equal(start, '2020-12-15T14:54:51+00:00');
});
