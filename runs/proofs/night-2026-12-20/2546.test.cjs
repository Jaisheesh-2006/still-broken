const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));

test('format("x") returns the same unix ms timestamp after tz() as moment', () => {
  const date = dayjs(1704437980110).tz('Asia/Tokyo');
  assert.equal(date.format('x'), '1704437980110');
  assert.equal(date.utc().format('x'), '1704437980110');
});
