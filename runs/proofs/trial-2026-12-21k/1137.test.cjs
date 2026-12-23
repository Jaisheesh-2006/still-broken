const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const relativeTime = require('dayjs/plugin/relativeTime');
const duration = require('dayjs/plugin/duration');

test('humanize keeps the exact amount of months for long durations', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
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
  dayjs.extend(relativeTime, config);
  dayjs.extend(duration);

  const amounts = [36, 37, 38, 9999];
  const actual = amounts.map((n) => parseInt(dayjs.duration(n, 'month').humanize(), 10));
  assert.deepEqual(actual, [36, 37, 38, 9999]);
});
