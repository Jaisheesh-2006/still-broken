const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/locale/en-gb');
const customParseFormat = require('dayjs/plugin/customParseFormat');

test('dayjs exposes locale and extend as functions that work for en-gb and customParseFormat', () => {
  assert.equal(typeof dayjs.locale, 'function');
  assert.equal(typeof dayjs.extend, 'function');
  assert.equal(dayjs.locale('en-gb'), 'en-gb');
  assert.equal(dayjs.locale(), 'en-gb');
  assert.equal(dayjs.extend(customParseFormat), dayjs);
  assert.equal(typeof dayjs().customParseFormat, 'undefined');
  assert.equal(dayjs.locale(), 'en-gb');
});
