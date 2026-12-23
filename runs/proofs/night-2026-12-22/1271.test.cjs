const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const tz = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(tz);

test('adding days across the Europe/London DST change keeps local midnight', () => {
  const date1 = dayjs.tz('2020-10-24', 'Europe/London').add(2, 'day').toISOString();
  const date2 = dayjs.tz('2020-10-26', 'Europe/London').toISOString();

  assert.equal(date2, '2020-10-26T00:00:00.000Z');
  assert.equal(date1, date2);
});
