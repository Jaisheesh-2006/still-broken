const { test } = require('node:test');

require('dayjs');

test('never ends', () => {
  for (;;) {
    // spin
  }
});
