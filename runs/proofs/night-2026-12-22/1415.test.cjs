const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('re-parsing the formatted 1910-10-25 in Europe/Lisbon does not lose minutes', () => {
  const zone = 'Europe/Lisbon';
  const first = dayjs.tz('1910-10-25', zone).format();
  assert.equal(first.startsWith('1910-10-25T00:00:00'), true);

  const second = dayjs(first).tz(zone).format();
  assert.equal(second, first);

  const third = dayjs(second).tz(zone).format();
  assert.equal(third, first);
});
