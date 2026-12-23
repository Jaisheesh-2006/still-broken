const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const relativeTime = require('dayjs/plugin/relativeTime');

test('fromNow gives "x minutes ago" for each past minute count', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  dayjs.extend(relativeTime);
  const stamps = [
    '2020-10-15T11:58:00Z',
    '2020-10-15T11:55:00Z',
    '2020-10-15T11:30:00Z',
    '2020-10-15T11:16:00Z'
  ];
  const texts = stamps.map((stamp) => dayjs(stamp).fromNow().replace(/\d+/, 'x'));
  assert.deepEqual(texts, [
    'x minutes ago',
    'x minutes ago',
    'x minutes ago',
    'x minutes ago'
  ]);
});
