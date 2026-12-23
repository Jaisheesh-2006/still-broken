const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const objectSupport = require('dayjs/plugin/objectSupport');
const utc = require('dayjs/plugin/utc');

dayjs.extend(objectSupport);
dayjs.extend(utc);

test('objectSupport does not conflict with the utc constructor', () => {
  const time = '2021-02-28 19:40:10';
  const d = dayjs.utc(dayjs(time));
  assert.equal(d.toISOString(), dayjs(time).toISOString());
  assert.equal(d.format('YYYY-MM-DD HH:mm:ss'), time);
});
