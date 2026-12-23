const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('timezone startOf day is correct around Australia/Melbourne DST end', () => {
  assert.equal(
    dayjs.tz('2021-04-01 08:00', 'Australia/Melbourne').startOf('day').format(),
    '2021-04-01T00:00:00+11:00'
  );
  assert.equal(
    dayjs.tz('2021-04-15 08:00', 'Australia/Melbourne').startOf('day').format().slice(0, 19),
    '2021-04-15T00:00:00'
  );
});
