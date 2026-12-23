const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(advancedFormat);
dayjs.extend(utc);
dayjs.extend(timezone);

test('z formats Asia/Kolkata and Asia/Calcutta as IST', () => {
  const formatting = 'MMM Do YYYY, h:mm a z';
  ['Asia/Kolkata', 'Asia/Calcutta'].forEach((zone) => {
    const result = dayjs.tz('2020-10-20 14:17', zone).format(formatting);
    assert.equal(result, 'Oct 20th 2020, 2:17 pm IST');
  });
});
