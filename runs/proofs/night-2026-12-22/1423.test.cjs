const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
require('dayjs/locale/ru');

dayjs.extend(advancedFormat);

test('Do MMMM in ru locale uses the genitive month name', () => {
  const date = dayjs('2021-03-21T12:00:00').locale('ru');
  assert.equal(date.format('Do MMMM'), '21 марта');
});
