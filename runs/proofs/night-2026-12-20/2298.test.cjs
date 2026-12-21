const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs.tz keeps 0001-01-01T00:00:00.000Z intact', () => {
  dayjs.tz.setDefault('America/Toronto');
  const minDate = '0001-01-01T00:00:00.000Z';
  const val1 = dayjs.tz(dayjs(minDate));
  assert.equal(val1.toISOString(), '0001-01-01T00:00:00.000Z');
});
