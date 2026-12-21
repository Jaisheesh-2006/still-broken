const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('pre-1911 Portuguese date keeps its wall-clock time when its formatted output is parsed again', () => {
  const zone = 'Europe/Lisbon';
  const wall = 'YYYY-MM-DDTHH:mm:ss';

  const first = dayjs.tz('1910-10-25', zone);
  assert.equal(first.format(wall), '1910-10-25T00:00:00');

  const second = dayjs(first.format()).tz(zone);
  assert.equal(second.format(wall), '1910-10-25T00:00:00');

  const third = dayjs(second.format()).tz(zone);
  assert.equal(third.format(wall), '1910-10-25T00:00:00');
});
