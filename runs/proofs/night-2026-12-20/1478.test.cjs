const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test('dayjs.utc(datestring) gives the date string as UTC', () => {
  const datestring = '2021-05-18T10:00:00';
  const date = dayjs.utc(datestring);
  assert.equal(date.isUTC(), true);
  assert.equal(date.format('YYYY-MM-DDTHH:mm:ss'), datestring);
  assert.equal(date.toISOString().slice(0, datestring.length), datestring);
  assert.equal(date.toDate().getUTCHours(), date.hour());
});
