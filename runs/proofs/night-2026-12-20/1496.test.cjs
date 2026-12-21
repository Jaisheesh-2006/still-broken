const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('isDayjs is true for a dayjs object from another dayjs copy', () => {
  const own = dayjs('2021-05-21 11:22:33');
  assert.equal(own.format('YYYY-MM-DD HH:mm:ss'), '2021-05-21 11:22:33');

  // Stand-in for an instance from another dayjs copy (window.dayjs):
  // same own state, but not an instance of this copy's Dayjs class.
  const foreign = Object.assign({}, own);
  assert.equal(foreign instanceof own.constructor, false);
  assert.equal(dayjs.isDayjs(foreign), true);
});
