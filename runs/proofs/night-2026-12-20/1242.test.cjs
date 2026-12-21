const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

test('dayjs.locale() and dayjs.extend() work on the imported dayjs', () => {
  assert.equal(dayjs.locale('en-gb', { name: 'en-gb' }), 'en-gb');
  assert.equal(dayjs.locale(), 'en-gb');
  assert.equal(dayjs.extend(customParseFormat), dayjs);
});
