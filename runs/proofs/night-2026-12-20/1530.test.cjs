const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/objectSupport'));
dayjs.extend(require('dayjs/plugin/utc'));

test('objectSupport should not conflict with the utc constructor', () => {
  const time = '2021-02-28T18:40:10.000Z';
  const d = dayjs.utc(dayjs(time));
  assert.equal(d.toISOString(), '2021-02-28T18:40:10.000Z');
});
