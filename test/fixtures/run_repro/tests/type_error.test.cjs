const { test } = require('node:test');

require('dayjs');

test('throws a type error', () => {
  throw new TypeError('custom type problem');
});

test('still fine', () => {});
