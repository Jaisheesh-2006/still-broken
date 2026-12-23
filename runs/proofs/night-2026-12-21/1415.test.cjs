const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('formatting a 1910 Lisbon date and parsing it again returns the same output', () => {
  const zone = 'Europe/Lisbon';

  const first = dayjs.tz('1910-10-25', zone);
  const second = dayjs(first.format()).tz(zone);
  assert.equal(second.format(), first.format());

  const third = dayjs(second.format()).tz(zone);
  assert.equal(third.format(), first.format());
});
