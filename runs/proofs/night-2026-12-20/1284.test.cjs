const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/localizedFormat'));

test('format() of a dayjs.utc object respects the current timezone like fromNow does', () => {
  const date = dayjs.utc('2020-12-20T23:30:00.000');
  // the same instant as a plain (current-timezone) dayjs object
  const local = dayjs(date.valueOf());

  assert.equal(date.format(), local.format());
  assert.equal(date.format('LLL'), local.format('LLL'));
});
