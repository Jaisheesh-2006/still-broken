const { test } = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const fakePlugin = require('dayjs/plugin/fake');

test('a plugin from the same version loads and works', () => {
  dayjs.extend(fakePlugin);
  assert.strictEqual(dayjs('2018-04-01').fakeYear(), 2018);
});
