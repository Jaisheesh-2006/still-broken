const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));
dayjs.extend(require('dayjs/plugin/quarterOfYear'));

test('d1.add(u1) is not Invalid Date when quarterOfYear is extended after duration', () => {
  const d1 = dayjs('2019-01-01T12:00:00.000Z');
  const u1 = dayjs.duration(10, 'days');
  const result = d1.add(u1);

  assert.notEqual(result.format(), 'Invalid Date');
  assert.equal(result.valueOf(), new Date('2019-01-11T07:00:00-05:00').getTime());
});
