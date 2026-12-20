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

test('humanize reports the exact month count for durations over 36 months', (t) => {
  // freeze "now" so humanize() (which measures from the current time) is deterministic
  t.mock.timers.enable({ apis: ['Date'], now: 1604188800000 });
  const months = (n) => parseInt(dayjs.duration(n, 'month').humanize(), 10);
  assert.equal(months(37), 37);
  assert.equal(months(9999), 9999);
});
