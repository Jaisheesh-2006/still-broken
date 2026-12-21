const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/weekOfYear'));

test('dayjs("2021-07-21").week() returns 29', () => {
  assert.equal(dayjs('2021-07-21').week(), 29);
});
