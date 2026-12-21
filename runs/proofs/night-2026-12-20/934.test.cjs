const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('JSON.stringify preserves the timezone offset of the parsed timestamp', () => {
  const timestamp = dayjs('2019-11-26T17:28:35.518+03:00');
  const actualJson = JSON.stringify(timestamp);
  const expectedJson = '"2019-11-26T17:28:35.518+03:00"';
  assert.equal(actualJson, expectedJson);
});
