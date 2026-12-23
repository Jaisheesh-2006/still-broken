const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

test('tz() keeps the offset of the date itself when the plugin is loaded in winter', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-01-15T12:00:00Z') });
  dayjs.extend(utc);
  dayjs.extend(timezone);
  assert.equal(
    dayjs.tz('2020-08-01', 'Europe/Paris').tz('Europe/Paris').format(),
    '2020-08-01T00:00:00+02:00'
  );
});
