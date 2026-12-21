const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test('dayjs.utc accepts a dayjs object like a plain string', () => {
  const plainDate = '2018-02-20T23:59:59.000Z';
  const obj = dayjs(plainDate);
  const expected = '2018-02-20T23:59:59.000Z';

  assert.equal(dayjs.utc(plainDate).toISOString(), expected);
  assert.equal(dayjs.utc(obj).toISOString(), expected);
  assert.equal(dayjs(plainDate).utc().toISOString(), expected);
  assert.equal(dayjs(obj).utc().toISOString(), expected);
  assert.equal(dayjs.utc(obj.toDate()).toISOString(), expected);
  assert.equal(dayjs.utc(obj).valueOf(), obj.valueOf());
  assert.equal(dayjs.utc(obj).isUTC(), true);
});
