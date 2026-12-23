const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const relativeTime = require('dayjs/plugin/relativeTime');

test('from() and fromNow() give "x minutes ago" for past dates', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  dayjs.extend(relativeTime);
  const reference = dayjs('2020-10-15T12:00:00Z');
  const stamps = [
    '2020-10-15T11:58:00Z',
    '2020-10-15T11:45:00Z',
    '2020-10-15T11:16:00Z'
  ];
  const fromTexts = stamps.map((stamp) => dayjs(stamp).from(reference).replace(/\d+/, 'x'));
  const nowTexts = stamps.map((stamp) => dayjs(stamp).fromNow().replace(/\d+/, 'x'));
  assert.deepEqual(fromTexts, ['x minutes ago', 'x minutes ago', 'x minutes ago']);
  assert.deepEqual(nowTexts, ['x minutes ago', 'x minutes ago', 'x minutes ago']);
});
