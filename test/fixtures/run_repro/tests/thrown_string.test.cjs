const { test } = require('node:test');

require('dayjs');

test('throws a string', () => {
  throw 'boom string';
});
