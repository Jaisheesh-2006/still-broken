const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('issue 878: isAfter after utc().add(1, "hour") returns false', () => {
  const formatter = 'YYYY-MM-DD HH:mm:ss';

  const result = dayjs('2020-04-23T15:00:00')
    .utc()
    .add(1, 'hour')
    .isAfter(dayjs('2020-04-23T09:00:00'));

  const utcText = dayjs('2020-04-23T15:00:00').utc().format(formatter);
  const localText = dayjs('2020-04-23T09:00:00').format(formatter);

  assert.equal(result, false, `utc ${utcText} + 1 hour is not after local ${localText}`);
});
