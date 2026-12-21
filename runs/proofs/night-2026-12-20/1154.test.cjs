const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/advancedFormat'));
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('z formats Asia/Kolkata as IST', () => {
  const formatted = dayjs.tz('2020-10-20 14:17', 'Asia/Kolkata').format('MMM Do YYYY, h:mm a z');
  assert.equal(formatted, 'Oct 20th 2020, 2:17 pm IST');
});
