const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('isDayjs is true for a dayjs instance that is not of this copy of the Dayjs class', () => {
  // issue 1: expect true
  assert.equal(dayjs.isDayjs(dayjs()), true);

  // A plain copy of an instance's own fields has no Dayjs prototype, so it is not an
  // instanceof this copy's Dayjs class, like an instance made by another copy (window.dayjs).
  const own = dayjs('2021-05-21 11:22:33');
  const foreign = Object.assign({}, own);
  assert.equal(foreign instanceof own.constructor, false);

  // issue 1: expect true for a dayjs object from another copy
  assert.equal(dayjs.isDayjs(foreign), true);
});
