const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const advancedFormat = require('dayjs/plugin/advancedFormat');

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(advancedFormat);

test('format("x") returns the same timestamp after tz() as after utc()', () => {
  const date = dayjs(1704437980110).tz('Asia/Tokyo');
  assert.equal(date.format('x'), '1704437980110');
  assert.equal(date.utc().format('x'), '1704437980110');
});
