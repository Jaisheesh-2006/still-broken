const { test } = require('node:test');

require('dayjs');
require('no-such-package-xyz');

test('never reached', () => {});
