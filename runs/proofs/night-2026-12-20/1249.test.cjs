const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('dayjs().tz().toDate() with a default timezone gives the same Date as dayjs().toDate()', () => {
  const input = '2020-12-04 15:45:37';
  const expected = dayjs(input).toDate();

  dayjs.tz.setDefault('Asia/Shanghai');

  const actual = dayjs(input).tz().toDate();

  assert.equal(actual.toString(), expected.toString());
  assert.equal(actual.getTime(), expected.getTime());
});
