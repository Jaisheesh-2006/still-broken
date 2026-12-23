const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const relativeTime = require('dayjs/plugin/relativeTime');

test('custom relativeTime thresholds are honoured', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });
  const config = {
    thresholds: [
      { l: 's', r: 1, d: 'second' },
      { l: 'm', r: 89 },
      { l: 'mm', r: 59, d: 'minute' },
      { l: 'h', r: 89 },
      { l: 'hh', r: 23, d: 'hour' },
      { l: 'd', r: 35 },
      { l: 'dd', r: 29, d: 'day' },
      { l: 'M', r: 1 },
      { l: 'MM', r: 11, d: 'month' },
      { l: 'y' },
      { l: 'yy', d: 'year' }
    ],
    rounding: Math.floor
  };

  dayjs.extend(relativeTime, config);

  assert.equal(dayjs().add(10, 's').fromNow(), 'in 10 seconds');
});
