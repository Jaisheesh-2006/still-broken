const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/locale/en-gb');
const customParseFormat = require('dayjs/plugin/customParseFormat');

test('dayjs.locale en-gb and extend customParseFormat give locale-aware parsing', () => {
  assert.equal(dayjs.locale('en-gb'), 'en-gb');
  assert.equal(dayjs.extend(customParseFormat), dayjs);
  const short = dayjs('15/10/2020', 'L');
  assert.equal(short.isValid(), true);
  assert.equal(short.format('YYYY-MM-DD'), '2020-10-15');
  const long = dayjs('15 October 2020', 'LL');
  assert.equal(long.isValid(), true);
  assert.equal(long.format('YYYY-MM-DD'), '2020-10-15');
  const ordinal = dayjs('15th October 2020', 'Do MMMM YYYY');
  assert.equal(ordinal.isValid(), true);
  assert.equal(ordinal.format('YYYY-MM-DD'), '2020-10-15');
  assert.equal(short.locale(), 'en-gb');
  assert.equal(dayjs.locale(), 'en-gb');
});
