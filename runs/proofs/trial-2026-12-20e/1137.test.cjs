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

test('relativeTime humanizes long month durations with the exact month count', (t) => {
  // Duration.humanize() is relative to the current time, so freeze the clock (2020-10-20T00:00:00Z).
  t.mock.timers.enable({ apis: ['Date'], now: 1603152000000 });
  const months = (n) => parseInt(dayjs.duration(n, 'month').humanize(), 10);
  assert.deepEqual([months(36), months(37), months(38), months(9999)], [36, 37, 38, 9999]);
});
