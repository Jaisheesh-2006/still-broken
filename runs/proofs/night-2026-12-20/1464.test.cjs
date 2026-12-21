const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('dayjs.duration("PT30S").seconds() returns a number', () => {
  const seconds = dayjs.duration('PT30S').seconds();
  assert.equal(typeof seconds, 'number');
  assert.equal(seconds, 30);
});
