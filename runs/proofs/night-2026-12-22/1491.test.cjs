const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

const missing = (value) => [undefined, 0].includes(value);

test('month and week durations are kept as separate units', () => {
  assert.equal(dayjs.duration('P1M').months(), 1);
  assert.ok(missing(dayjs.duration('P1M').weeks()));

  assert.equal(dayjs.duration('P4W').weeks(), 4);
  assert.ok(missing(dayjs.duration('P4W').months()));

  assert.equal(dayjs.duration('P1M4W').months(), 1);
  assert.equal(dayjs.duration('P1M4W').weeks(), 4);
});
