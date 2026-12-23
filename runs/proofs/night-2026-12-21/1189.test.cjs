const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('isSame day is false for UTC dates on 2020-10-13 and 2020-10-12', () => {
  const a = '2020-10-13T03:30:00.000Z';
  const b = '2020-10-12T04:53:43.427Z';
  assert.strictEqual(dayjs(a).isSame(b, 'day'), false);
  assert.strictEqual(dayjs(a).tz('UTC').isSame(b, 'day'), false);
  assert.strictEqual(dayjs(a).tz('UTC').isSame(dayjs(b).tz('UTC'), 'day'), false);
  assert.strictEqual(dayjs(b).tz('UTC').isSame(a, 'day'), false);
  assert.strictEqual(dayjs(a).isSame(dayjs(b).tz('UTC'), 'day'), false);
  assert.strictEqual(dayjs(b).isSame(dayjs(a).tz('UTC'), 'day'), false);
});
