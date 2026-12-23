const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('issue 878: isAfter after utc().add(1, "hour") returns false', () => {
  const formatter = 'YYYY-MM-DD HH:mm:ss';
  const utcValue = dayjs('2020-04-23T15:00:00').utc();
  const localValue = dayjs('2020-04-23T09:00:00');

  const result = utcValue.add(1, 'hour').isAfter(localValue);

  assert.equal(typeof utcValue.format(formatter), 'string');
  assert.equal(typeof localValue.format(formatter), 'string');
  assert.equal(result, false);
});
