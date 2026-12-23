const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const relativeTime = require('dayjs/plugin/relativeTime');
const duration = require('dayjs/plugin/duration');

const config = {
  thresholds: [
    { l: 's', r: 59, d: 'second' },
    { l: 'm', r: 59 },
    { l: 'mm', r: 59, d: 'minute' },
    { l: 'h', r: 23 },
    { l: 'hh', r: 23, d: 'hour' },
    { l: 'd', r: 29 },
    { l: 'dd', r: 29, d: 'day' },
    { l: 'M', r: 1 },
    { l: 'MM', r: 9999, d: 'month' }
  ]
};

test('humanize reports the exact number of months above 36', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  dayjs.extend(relativeTime, config);
  dayjs.extend(duration);

  const months = [36, 37, 38, 9999];
  const actual = months.map((m) => Number(dayjs.duration(m, 'month').humanize().split(' ')[0]));
  assert.deepEqual(actual, [36, 37, 38, 9999]);
});
