const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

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

dayjs.extend(require('dayjs/plugin/relativeTime'), config);
dayjs.extend(require('dayjs/plugin/duration'));

test('duration humanize outputs the correct amount of months', () => {
  const months = [36, 37, 38, 9999];
  const actual = months.map((m) =>
    parseInt(dayjs.duration(m, 'month').humanize(), 10)
  );
  assert.deepEqual(actual, [36, 37, 38, 9999]);
});
