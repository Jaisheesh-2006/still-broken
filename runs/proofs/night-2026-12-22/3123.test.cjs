const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('dayjs.tz(ms, "UTC").startOf("day") returns the UTC midnight of the same day', () => {
  const ms = new Date('2024-11-03T23:00:00Z').getTime();
  const expected = new Date('2024-11-03T00:00:00Z').getTime();

  const correct = dayjs.utc(ms).startOf('day').valueOf();
  const buggy = dayjs.tz(ms, 'UTC').startOf('day').valueOf();

  assert.equal(new Date(correct).toISOString(), '2024-11-03T00:00:00.000Z');
  assert.equal(correct, expected);
  assert.equal(new Date(buggy).toISOString(), '2024-11-03T00:00:00.000Z');
  assert.equal(buggy, expected);
  assert.equal(buggy, correct);
});
