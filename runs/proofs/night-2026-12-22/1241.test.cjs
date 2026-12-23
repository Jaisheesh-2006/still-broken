const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/utcOffset'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('creating a UTC object from a dayjs object keeps the original date', () => {
  const plainDate = '2018-02-20T23:59:59.000Z';
  const obj = dayjs(plainDate);
  const shifted = dayjs(plainDate).utcOffset(60);
  const utcObj = dayjs.utc(plainDate);

  assert.equal(dayjs.utc(plainDate).toISOString(), plainDate);
  assert.equal(dayjs.utc(obj).toISOString(), plainDate);
  assert.equal(dayjs(plainDate).utc().toISOString(), plainDate);
  assert.equal(dayjs(obj).utc().toISOString(), plainDate);
  assert.equal(dayjs.utc(obj.toDate()).toISOString(), plainDate);

  assert.equal(dayjs.utc(obj).format('YYYY-MM-DD HH:mm:ss'), '2018-02-20 23:59:59');
  assert.equal(dayjs.utc(obj).valueOf(), obj.valueOf());
  assert.equal(dayjs.utc(obj).isUTC(), true);
  assert.equal(dayjs.utc(utcObj).toISOString(), plainDate);
  assert.equal(dayjs.utc(shifted).toISOString(), plainDate);
  assert.equal(dayjs(shifted).utc().toISOString(), plainDate);
});
