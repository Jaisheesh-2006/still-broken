const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

test("dayjs('2020/11/20T19:01:03.775Z').utc() gives the same object as the dashed date", () => {
  const works = dayjs('2020-11-20T19:01:03.775Z').utc();
  const failing = dayjs('2020/11/20T19:01:03.775Z').utc();
  const obj = failing.toObject();
  assert.equal(failing.isValid(), true);
  assert.equal(obj.years, 2020);
  assert.equal(obj.date, 20);
  assert.equal(obj.hours, 19);
  assert.equal(obj.minutes, 1);
  assert.equal(obj.seconds, 3);
  assert.equal(obj.milliseconds, 775);
  assert.deepEqual(obj, works.toObject());
});
