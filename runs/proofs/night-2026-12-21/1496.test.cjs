const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('an instance from another dayjs copy is a dayjs object and keeps 11:22:33', () => {
  const own = dayjs('2021-05-21 11:22:33');

  // Rebuild the instance on a copy of its prototype, so it has every method and own field
  // of a real instance but is not an instance of this copy's Dayjs class (like window.dayjs).
  const copiedProto = Object.assign({}, Object.getPrototypeOf(own));
  const foreign = Object.assign(Object.create(copiedProto), own);
  assert.equal(foreign instanceof own.constructor, false);
  assert.equal(foreign.format('YYYY-MM-DD HH:mm:ss'), '2021-05-21 11:22:33');

  // issue 1: dayjs2.isDayjs(dayjs()) expects true, logs false
  assert.equal(dayjs.isDayjs(foreign), true);

  // issue 2: expects 2021-05-21 11:22:33, logs 2021-05-21 00:00:00
  assert.equal(dayjs(foreign).format('YYYY-MM-DD HH:mm:ss'), '2021-05-21 11:22:33');
  assert.equal(dayjs(foreign).valueOf(), own.valueOf());
});
