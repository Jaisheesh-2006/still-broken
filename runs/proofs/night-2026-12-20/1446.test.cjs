const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));
dayjs.extend(require('dayjs/plugin/quarterOfYear'));

test('adding a duration works when quarterOfYear is loaded after duration', () => {
  const d1 = dayjs('2019-01-01T12:00:00.000Z');
  const u1 = dayjs.duration(10, 'days');
  const formatted = d1.add(u1).format();

  assert.notEqual(formatted, 'Invalid Date');
  // The issue expects 2019-01-11T07:00:00-05:00, the same instant whatever the zone
  assert.equal(formatted, dayjs('2019-01-11T07:00:00-05:00').format());
});
