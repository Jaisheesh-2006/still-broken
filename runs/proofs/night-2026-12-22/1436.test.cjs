const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('dayjs.tz honours an offset written in the input string', () => {
  assert.equal(
    dayjs.tz('2021-03-31T00:00:00-0400', 'Etc/GMT+4').format(),
    '2021-03-31T00:00:00-04:00'
  );
  assert.equal(
    dayjs.tz('2021-03-31T00:00:00', 'Etc/GMT+4').format(),
    '2021-03-31T00:00:00-04:00'
  );
  assert.equal(
    dayjs.tz('2021-03-31T00:00:00+0800', 'Etc/GMT+4').format(),
    '2021-03-30T12:00:00-04:00'
  );
});
