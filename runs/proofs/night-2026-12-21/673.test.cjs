const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs().toDate() gives the local time of GMT+08:00, not the GMT time', () => {
  const date = dayjs(new Date(76)).toDate();
  const match = /GMT([+-]\d\d)(\d\d)/.exec(date.toString());
  assert.equal(`GMT${match[1]}:${match[2]}`, 'GMT+08:00');
  assert.equal(date.getHours(), 8);
});
