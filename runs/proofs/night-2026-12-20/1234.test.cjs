const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test("dayjs('2020/11/20T19:01:03.775Z').utc() converts like dayjs('2020-11-20T19:01:03.775Z').utc()", () => {
  const good = dayjs('2020-11-20T19:01:03.775Z').utc();
  const d = dayjs('2020/11/20T19:01:03.775Z').utc();
  assert.equal(d.isValid(), true);
  assert.equal(d.toISOString(), '2020-11-20T19:01:03.775Z');
  assert.equal(d.valueOf(), good.valueOf());
});
