const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/duration'));

test('duration valueOf is comparable so d2 > d1 is true', () => {
  const d1 = dayjs.duration(1, 'second');
  const d2 = dayjs.duration(2, 'second');
  assert.equal(d2 > d1, true);
});
