const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('issue 878: utc compare returns false', () => {
  assert.equal(
    dayjs('2020-04-23T15:00:00').utc().add(1, 'hour').isAfter(dayjs('2020-04-23T09:00:00')),
    false
  );
});
