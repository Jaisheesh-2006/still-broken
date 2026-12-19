const { test } = require('node:test');

require('dayjs');

test('long error message', () => {
  throw new TypeError('x'.repeat(2000));
});
