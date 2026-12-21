const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz.guess returns the default timezone set with dayjs.tz.setDefault', () => {
  dayjs.tz.setDefault('America/Toronto');
  assert.equal(dayjs.tz.guess(), 'America/Toronto');
});
