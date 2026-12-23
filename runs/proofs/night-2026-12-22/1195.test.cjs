const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('dayjs.tz.guess reports the default timezone set with setDefault', () => {
  dayjs.tz.setDefault('America/Toronto');
  assert.equal(dayjs.tz.guess(), 'America/Toronto');
});
