const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

test('ISO duration months and weeks are not converted into each other', () => {
  assert.equal(dayjs.duration('P1M').months(), 1);
  assert.equal(dayjs.duration('P1M').weeks(), undefined);

  assert.equal(dayjs.duration('P4W').weeks(), 4);
  assert.equal(dayjs.duration('P4W').months(), undefined);

  assert.equal(dayjs.duration('P1M4W').months(), 1);
  assert.equal(dayjs.duration('P1M4W').weeks(), 4);
});
